import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import argon2 from 'argon2';
import type { SecrecyStatus, UserSecretKeyRow } from '@deveye/types';
import { deriveSessionKey, webCryptoProvider } from '@deveye/types/crypto';

import type { Database } from '@/db';
import type { WrapState } from '@/db/repos/userSecretKeys';
import Encryption from '@/Services/Encryption';
import { clearAttempts } from '@/Services/attempts';
import { createSecureStore, forgetSessionDek } from '@/Services/SecureStore';
import { FeatureError, type FeatureContext } from '../_define';
import { secrecyUnlockFeature } from './index';

/**
 * Le déverrouillage tel qu'un appareil le demande : par la clé de session qu'il
 * a tirée du mot de passe, ou une dernière fois par le mot de passe pour un
 * compte d'avant. Sur le vrai service de clés et le vrai magasin de session.
 */

const crypt = new Encryption('a'.repeat(32), 'b'.repeat(32));
const PASSWORD = 'correct horse battery staple';
const SALT = Buffer.from('000102030405060708090a0b0c0d0e0f', 'hex');
const DEK = Buffer.alloc(32, 7);

const argon = (secret: string): Promise<Buffer> =>
    argon2.hash(secret, {
        type: argon2.argon2id,
        raw: true,
        hashLength: 32,
        salt: SALT,
        memoryCost: 65_536,
        timeCost: 3,
        parallelism: 1
    });

/** Ce que l'appareil envoie : la clé de session de ce mot de passe, sous le sel de la ligne. */
async function sessionKeyOf(password: string): Promise<string> {
    const key = await deriveSessionKey(webCryptoProvider(), new Uint8Array(await argon(password)));
    return Buffer.from(key).toString('base64url');
}

async function passwordRow(userId: number, version: 2 | 3): Promise<UserSecretKeyRow> {
    const kek = version === 2 ? await argon(PASSWORD) : Buffer.from(await sessionKeyOf(PASSWORD), 'base64url');
    return {
        user_id: userId,
        dek_wrapped: Encryption.encryptWithKey(kek, DEK),
        open_dek_wrapped: null,
        wrap_mode: 'password',
        kdf_salt: SALT,
        recovery_wrapped: null,
        recovery_salt: null,
        version,
        recovery_version: 1,
        created: 0,
        updated: 0
    };
}

function setup(row: UserSecretKeyRow) {
    const userId = row.user_id;
    const sessionId = `session-${userId}`;
    let stored = row;
    const audits: string[] = [];
    const db = {
        userSecretKeys: {
            get: async () => stored,
            setWrap: async (_id: number, state: WrapState) => {
                stored = {
                    ...stored,
                    dek_wrapped: state.dekWrapped,
                    wrap_mode: state.wrapMode,
                    kdf_salt: state.kdfSalt,
                    version: state.version
                };
            }
        },
        users: { findById: async () => ({ re_auth_interval: null }) }
    } as unknown as Database;
    const { store, keys } = createSecureStore(db, crypt, { id: 1, kind: 'personal', owner_user_id: userId }, sessionId);
    const ctx = {
        userId,
        sessionId,
        db,
        secretKeys: keys,
        secure: store,
        audit: (entry: { action: string }) => void audits.push(entry.action)
    } as unknown as FeatureContext;
    clearAttempts('unlock', String(userId));
    forgetSessionDek(sessionId);
    const unlock = (input: { sessionKey: string } | { password: string }): Promise<{ status: SecrecyStatus }> =>
        secrecyUnlockFeature.handler(ctx, input);
    return { unlock, audits, row: () => stored, store };
}

const refused = (code: string) => (error: unknown) => error instanceof FeatureError && error.code === code;

describe('secrecy.unlock', () => {
    it('ouvre la session par la clé que l’appareil a tirée, sans recevoir le mot de passe', async () => {
        const { unlock, audits, store } = setup(await passwordRow(101, 3));
        const { status } = await unlock({ sessionKey: await sessionKeyOf(PASSWORD) });

        assert.equal(status.unlocked, true);
        assert.equal(status.kdf?.scheme, 'session');
        assert.equal(await store.decrypt(await store.encrypt('lisible')), 'lisible');
        assert.deepEqual(audits, ['secrecy.unlock']);
    });

    it('refuse une clé fausse comme un mot de passe faux, et la compte', async () => {
        const { unlock, audits, store } = setup(await passwordRow(102, 3));
        const wrong = await sessionKeyOf('un autre mot de passe');

        await assert.rejects(unlock({ sessionKey: wrong }), refused('auth_invalid'));
        assert.equal(await store.isUnlockedPassive(), false);
        assert.deepEqual(audits, ['secrecy.unlock_failed']);

        // Le compteur du compte se ferme au bout de quelques essais, bonne clé comprise.
        let locked = false;
        for (let attempt = 0; attempt < 20 && !locked; attempt += 1) {
            await unlock({ sessionKey: wrong }).catch((error: unknown) => {
                locked = !refused('auth_invalid')(error);
            });
        }
        assert.equal(locked, true);
        await assert.rejects(unlock({ sessionKey: await sessionKeyOf(PASSWORD) }));
    });

    it('ne prend plus le mot de passe d’un compte sous clé de session, sans rien compter', async () => {
        const { unlock, audits } = setup(await passwordRow(103, 3));
        await assert.rejects(unlock({ password: PASSWORD }), refused('conflict'));
        assert.deepEqual(audits, []);
        assert.equal((await unlock({ sessionKey: await sessionKeyOf(PASSWORD) })).status.unlocked, true);
    });

    it('prend une dernière fois le mot de passe d’un compte d’avant, et le passe sous clé de session', async () => {
        const { unlock, row } = setup(await passwordRow(104, 2));
        await assert.rejects(unlock({ sessionKey: await sessionKeyOf(PASSWORD) }), refused('conflict'));

        const { status } = await unlock({ password: PASSWORD });
        assert.equal(status.unlocked, true);
        assert.equal(status.kdf?.scheme, 'session');
        assert.equal(row().version, 3);

        // Désormais l'appareil tire sa clé du sel que le statut lui donne.
        if (status.kdf?.scheme !== 'session') return;
        const master = await argon2.hash(PASSWORD, {
            type: argon2.argon2id,
            raw: true,
            hashLength: 32,
            salt: Buffer.from(status.kdf.salt, 'base64url'),
            memoryCost: status.kdf.memoryKiB,
            timeCost: status.kdf.iterations,
            parallelism: status.kdf.parallelism
        });
        const key = Buffer.from(await deriveSessionKey(webCryptoProvider(), new Uint8Array(master)));
        assert.equal((await unlock({ sessionKey: key.toString('base64url') })).status.unlocked, true);
        await assert.rejects(unlock({ password: PASSWORD }), refused('conflict'));
    });
});

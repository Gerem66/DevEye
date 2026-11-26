import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';

import argon2 from 'argon2';

import type { Database } from '@/db';
import type { WrapState } from '@/db/repos/userSecretKeys';
import { deviceKeys } from '@/Services/debug/e2e/device';
import Encryption from '@/Services/Encryption';
import { SecretKeyService } from '@/Services/SecretKeyService';
import type { UserSecretKeyRow } from '@deveye/types';
import { hashPassword } from './argon';
import { authKeyOfPassword, hashAuthKey, setAuthSalt, verifyAuthKey } from './authKey';
import { checkPasswordProof, leavePasswordScheme, verifyLoginProof } from './passwordScheme';

const PASSWORD = 'un mot de passe d’avant';

beforeEach(() => setAuthSalt(Buffer.alloc(16, 3)));
afterEach(() => setAuthSalt(null));

describe('ce que vaut une preuve de connexion', () => {
    it('une clé ouvre un compte passé à la clé, et rien d’autre', async () => {
        const key = await authKeyOfPassword(PASSWORD);
        const row = { password_hash: await hashAuthKey(key), auth_scheme: 'key' as const };
        assert.deepEqual(await verifyLoginProof(row, 'key', key), { valid: true, tried: true });
        assert.deepEqual(await verifyLoginProof(row, 'key', 'x'.repeat(43)), { valid: false, tried: true });
        // Son mot de passe ne l'ouvre plus, et n'y est même pas confronté.
        assert.deepEqual(await verifyLoginProof(row, 'password', PASSWORD), { valid: false, tried: false });
    });

    it('un mot de passe ouvre un compte d’avant, que sa clé n’ouvre pas encore', async () => {
        const row = { password_hash: await hashPassword(PASSWORD), auth_scheme: 'password' as const };
        assert.deepEqual(await verifyLoginProof(row, 'password', PASSWORD), { valid: true, tried: true });
        assert.deepEqual(await verifyLoginProof(row, 'password', 'faux'), { valid: false, tried: true });
        const key = await authKeyOfPassword(PASSWORD);
        assert.deepEqual(await verifyLoginProof(row, 'key', key), { valid: false, tried: false });
    });

    it('un identifiant inconnu est refusé sous les deux formes, sans rien confronter', async () => {
        assert.deepEqual(await verifyLoginProof(null, 'key', 'x'.repeat(43)), { valid: false, tried: false });
        assert.deepEqual(await verifyLoginProof(null, 'password', PASSWORD), { valid: false, tried: false });
    });
});

describe('le dernier mot de passe d’un compte d’avant', () => {
    const crypt = new Encryption('a'.repeat(32), 'b'.repeat(32));

    /** Une DEK emballée comme avant la clé de session : Argon2id du mot de passe, seul le serveur sait la tirer. */
    async function legacyRow(userId: number, dek: Buffer, password: string): Promise<UserSecretKeyRow> {
        const salt = Buffer.alloc(16, 9);
        const key = await argon2.hash(password, {
            type: argon2.argon2id,
            raw: true,
            salt,
            hashLength: 32,
            memoryCost: 65_536,
            timeCost: 3,
            parallelism: 1
        });
        return {
            user_id: userId,
            dek_wrapped: Encryption.encryptWithKey(key, dek),
            open_dek_wrapped: null,
            wrap_mode: 'password',
            kdf_salt: salt,
            recovery_wrapped: 'copie-sous-le-code',
            recovery_salt: Buffer.alloc(16, 4),
            version: 2,
            recovery_version: 2,
            created: 0,
            updated: 0
        };
    }

    function harness(keyRow: UserSecretKeyRow | null) {
        const state = { hash: null as string | null, keyRow };
        const db = {
            users: { setAuthKeyHash: async (_id: number, hash: string) => void (state.hash = hash) },
            userSecretKeys: {
                get: async () => state.keyRow,
                setWrap: async (userId: number, wrap: WrapState) => {
                    if (!state.keyRow) return;
                    state.keyRow = {
                        ...state.keyRow,
                        user_id: userId,
                        dek_wrapped: wrap.dekWrapped,
                        wrap_mode: wrap.wrapMode,
                        kdf_salt: wrap.kdfSalt,
                        recovery_wrapped: wrap.recoveryWrapped,
                        recovery_salt: wrap.recoverySalt,
                        version: wrap.version,
                        recovery_version: wrap.recoveryVersion
                    };
                }
            }
        } as unknown as Database;
        return { state, db, keys: new SecretKeyService(db, crypt) };
    }

    it('pose le hachage de sa clé de connexion', async () => {
        const h = harness(null);
        await leavePasswordScheme(h.db, h.keys, 5, PASSWORD);
        assert.ok(h.state.hash);
        assert.ok(await verifyAuthKey(h.state.hash, await authKeyOfPassword(PASSWORD)));
    });

    it('monte l’emballage de sa DEK à la clé de session, sans toucher à son code de récupération', async () => {
        const dek = Buffer.alloc(32, 6);
        const h = harness(await legacyRow(5, dek, PASSWORD));
        await leavePasswordScheme(h.db, h.keys, 5, PASSWORD);

        const row = h.state.keyRow;
        assert.ok(row);
        const kdf = h.keys.kdfOf(row);
        assert.equal(kdf?.scheme, 'session');
        if (kdf?.scheme !== 'session') return;
        // Ce que l'appareil enverra au déverrouillage qui suit la connexion.
        const device = await deviceKeys(PASSWORD, kdf);
        assert.deepEqual(h.keys.unwrapWithSessionKey(row, Buffer.from(device.sessionKey, 'base64url')), dek);
        assert.equal(row.recovery_wrapped, 'copie-sous-le-code');
        assert.equal(row.recovery_version, 2);
    });

    it('prouvé dans la session : la clé pour un compte passé, le mot de passe pour un compte d’avant, qui passe alors', async () => {
        const key = await authKeyOfPassword(PASSWORD);
        const passed = { id: 5, password_hash: await hashAuthKey(key), auth_scheme: 'key' as const };
        const h = harness(null);
        assert.equal(await checkPasswordProof(h.db, h.keys, passed, { authKey: key }), 'ok');
        assert.equal(await checkPasswordProof(h.db, h.keys, passed, { authKey: 'x'.repeat(43) }), 'wrong');
        assert.equal(await checkPasswordProof(h.db, h.keys, passed, { password: PASSWORD }), 'form');
        assert.equal(h.state.hash, null, 'rien ne s’écrit pour un compte déjà passé');

        const before = { id: 5, password_hash: await hashPassword(PASSWORD), auth_scheme: 'password' as const };
        assert.equal(await checkPasswordProof(h.db, h.keys, before, { authKey: key }), 'form');
        assert.equal(await checkPasswordProof(h.db, h.keys, before, { password: 'faux' }), 'wrong');
        assert.equal(h.state.hash, null, 'un mot de passe faux ne fait passer personne');
        assert.equal(await checkPasswordProof(h.db, h.keys, before, { password: PASSWORD }), 'ok');
        assert.ok(h.state.hash && (await verifyAuthKey(h.state.hash, key)));
    });

    it('laisse tel quel un emballage que ce mot de passe n’ouvre pas', async () => {
        const before = await legacyRow(5, Buffer.alloc(32, 6), 'un autre secret');
        const h = harness(before);
        await leavePasswordScheme(h.db, h.keys, 5, PASSWORD);
        assert.equal(h.state.keyRow, before);
        assert.ok(h.state.hash, 'le compte passe quand même à la clé');
    });
});

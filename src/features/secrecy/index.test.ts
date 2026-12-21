import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import argon2 from 'argon2';
import type { SecrecyStatus, UserSecretKeyRow, WorkspaceRoleRow } from '@deveye/types';
import {
    deriveSessionKey,
    importHeldKey,
    newClientKey,
    newIdentity,
    openClientKey,
    openIdentity,
    openSealed,
    recoveryCopyOf,
    rewrapIdentity,
    seal,
    surrenderClientKey,
    webCryptoProvider,
    type AesKey
} from '@deveye/types/crypto';

import { authKeyOfPassword, hashAuthKey, setAuthSalt } from '@/auth/authKey';
import type { Database } from '@/db';
import { memoryClientKeys } from '@/db/repos/clientKeys.fake';
import { memoryIdentityKeys } from '@/db/repos/identityKeys.fake';
import { memoryMemberKeys } from '@/db/repos/memberKeys.fake';
import type { WrapState } from '@/db/repos/userSecretKeys';
import Encryption from '@/Services/Encryption';
import { clearAttempts } from '@/Services/attempts';
import { listClientKeys } from '@/Services/clientKeys';
import { deviceCrypto, deviceKeys, freshKdf } from '@/Services/debug/e2e/device';
import { createSecureStore, forgetSessionDek } from '@/Services/SecureStore';
import { accessEpochNow } from '../_access';
import { FeatureError, type FeatureContext } from '../_define';
import {
    secrecyDisableFeature,
    secrecyEnableFeature,
    secrecyRegenerateRecoveryFeature,
    secrecyStatusFeature,
    secrecyUnlockFeature
} from './index';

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

const COLLEAGUE = 206;
const COLLEAGUE_ROLE: WorkspaceRoleRow = {
    id: 1,
    workspace_id: 40,
    name: 'Tout',
    color: '',
    position: 0,
    all_features: 1,
    is_default: 0,
    created: 0,
    capabilities: '[]',
    features: '[]'
};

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

setAuthSalt(Buffer.alloc(16, 7));
/** La clé de connexion du compte, que l'activation vérifie, et son hachage : calculés une fois. */
const AUTH_KEY = authKeyOfPassword(PASSWORD);
const PASSWORD_HASH = AUTH_KEY.then(hashAuthKey);

function setup(row: UserSecretKeyRow) {
    const userId = row.user_id;
    const sessionId = `session-${userId}`;
    let stored = row;
    const audits: string[] = [];
    const clientKeys = memoryClientKeys();
    const identities = memoryIdentityKeys();
    const sealed = memoryMemberKeys();
    const db = {
        userSecretKeys: {
            get: async () => stored,
            setWrap: async (_id: number, state: WrapState) => {
                stored = {
                    ...stored,
                    dek_wrapped: state.dekWrapped,
                    wrap_mode: state.wrapMode,
                    kdf_salt: state.kdfSalt,
                    version: state.version,
                    recovery_wrapped: state.recoveryWrapped,
                    recovery_salt: state.recoverySalt,
                    recovery_version: state.recoveryVersion
                };
            },
            setRecovery: async (
                _id: number,
                state: Pick<WrapState, 'recoveryWrapped' | 'recoverySalt' | 'recoveryVersion'>
            ) => {
                stored = {
                    ...stored,
                    recovery_wrapped: state.recoveryWrapped,
                    recovery_salt: state.recoverySalt,
                    recovery_version: state.recoveryVersion
                };
            }
        },
        userClientKeys: clientKeys.userClientKeys,
        userIdentityKeys: identities.userIdentityKeys,
        memberKeys: sealed.memberKeys,
        workspaces: {
            findById: async (id: number) => ({ id, name: 'Atelier', owner_user_id: userId, kind: 'shared' })
        },
        // Un second membre, que son rôle laisse ouvrir toutes les fonctionnalités de l'espace.
        workspaceRoles: {
            listByWorkspace: async () => [COLLEAGUE_ROLE],
            memberRoles: async () => [{ userId: COLLEAGUE, roleId: COLLEAGUE_ROLE.id }]
        },
        users: {
            findById: async () => ({
                id: 1,
                re_auth_interval: null,
                password_hash: await PASSWORD_HASH,
                auth_scheme: 'key'
            })
        },
        // Comme la vraie : ce qui a été écrit avant de lever est défait.
        transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
            const before = {
                stored,
                keys: clientKeys.users.map((k) => ({ ...k })),
                identities: identities.rows.map((r) => ({ ...r })),
                copies: [...sealed.copies]
            };
            try {
                return await fn(db);
            } catch (e) {
                stored = before.stored;
                clientKeys.users.splice(0, clientKeys.users.length, ...before.keys);
                identities.rows.splice(0, identities.rows.length, ...before.identities);
                sealed.copies.splice(0, sealed.copies.length, ...before.copies);
                throw e;
            }
        }
    } as unknown as Database;
    const { store, keys } = createSecureStore(db, crypt, { id: 1, kind: 'personal', owner_user_id: userId }, sessionId);
    const ctx = {
        userId,
        sessionId,
        db,
        crypt,
        secretKeys: keys,
        secure: store,
        audit: (entry: { action: string }) => void audits.push(entry.action)
    } as unknown as FeatureContext;
    clearAttempts('unlock', String(userId));
    forgetSessionDek(sessionId);
    const unlock = (input: { sessionKey: string } | { password: string }): Promise<{ status: SecrecyStatus }> =>
        secrecyUnlockFeature.handler(ctx, input);
    const clientKeysOf = () => listClientKeys(db, crypt, userId, keys.isPasswordWrapped(stored));
    return {
        ctx,
        unlock,
        audits,
        row: () => stored,
        store,
        clientKeys: clientKeys.users,
        clientKeysOf,
        identities: identities.rows,
        sealed
    };
}

/** Un compte dont le serveur garde tout : DEK sous sa clé, et sa clé du navigateur avec. */
async function serverAccount(userId: number) {
    const account = setup({
        user_id: userId,
        dek_wrapped: crypt.sealFor('user-dek', DEK, `user_secret_keys:dek:${userId}`),
        open_dek_wrapped: null,
        wrap_mode: 'server',
        kdf_salt: null,
        recovery_wrapped: null,
        recovery_salt: null,
        version: 3,
        recovery_version: 3,
        created: 0,
        updated: 0
    });
    const [held] = await account.clientKeysOf();
    return { ...account, held };
}

/** Ce que l'appareil envoie pour activer : son sel, sa clé neuve, sa paire de clés, et son code s'il en tire un. */
async function enabling(userId: number, withCode: boolean) {
    const [kdf, recoveryKdf] = [freshKdf(), freshKdf()];
    const device = await deviceKeys(PASSWORD, kdf);
    const code = await deviceKeys('K7H29QXM4ZPTRW8N', recoveryKdf);
    const made = await newClientKey(deviceCrypto, { userId, kid: 2 }, device.kek, withCode ? code.kek : undefined);
    const identity = await newIdentity(deviceCrypto, userId, device.kek, withCode ? code.kek : undefined);
    return {
        kdf,
        recoveryKdf,
        device,
        code,
        made,
        identity,
        input: {
            proof: { authKey: await AUTH_KEY },
            kdfSalt: kdf.salt,
            sessionKey: device.sessionKey,
            clientKey: { kid: 2, wrapped: made.wrapped, recoveryWrapped: made.recoveryWrapped },
            identity,
            recovery: withCode ? { salt: recoveryKdf.salt, sessionKey: code.sessionKey } : undefined
        }
    };
}

async function sameKey(expected: AesKey, actual: AesKey): Promise<void> {
    const blob = await seal(deviceCrypto, expected, 1, 'la même');
    assert.equal(await openSealed(deviceCrypto, () => actual, blob), 'la même');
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

describe('secrecy.enable', () => {
    it('emballe la DEK sous le sel de l’appareil, et prend sa clé neuve à la place de celle que le serveur gardait', async () => {
        const account = await serverAccount(201);
        const sent = await enabling(201, true);
        const { status } = await secrecyEnableFeature.handler(account.ctx, sent.input);

        assert.equal(status.enabled, true);
        assert.deepEqual(status.kdf, { scheme: 'session', ...sent.kdf });
        assert.deepEqual(status.recovery, { scheme: 'session', ...sent.recoveryKdf });
        // Les deux secrets rouvrent la DEK, chacun par sa clé de session.
        forgetSessionDek('session-201');
        assert.equal((await account.unlock({ sessionKey: sent.device.sessionKey })).status.unlocked, true);
        assert.ok(
            account.ctx.secretKeys
                .unwrapWithRecoverySessionKey(account.row(), Buffer.from(sent.code.sessionKey, 'base64url'))
                .equals(DEK)
        );

        const keys = await account.clientKeysOf();
        assert.deepEqual(keys[0], { ...account.held, state: 'retiring' });
        assert.deepEqual(
            { ...keys[1], wrapped: '' },
            { kid: 2, state: 'current', wrapped: '', held: null, recoveryCopy: true }
        );
        await sameKey(
            sent.made.key,
            await openClientKey(deviceCrypto, { userId: 201, kid: 2 }, sent.device.kek, keys[1].wrapped ?? '')
        );
        // La paire de clés du compte naît avec : ses deux emballages, tels que l'appareil les a faits.
        assert.deepEqual(account.identities, [
            {
                user_id: 201,
                public_key: sent.identity.publicKey,
                wrapped: sent.identity.wrapped,
                recovery_wrapped: sent.identity.recoveryWrapped
            }
        ]);
    });

    it('rend leurs droits aux connexions assises du compte, que le changement de mode vient de périmer', async () => {
        const account = await serverAccount(206);
        const sent = await enabling(206, true);
        const resynced: number[] = [];
        Object.assign(account.ctx.db, {
            workspaces: { findAccessibleByUser: async () => [] },
            workspaceMembers: { listByWorkspaceIds: async () => [] }
        });
        Object.assign(account.ctx, {
            workspaceId: 9,
            live: { resync: async (_db: Database, workspaceId: number) => void resynced.push(workspaceId) }
        });
        const before = accessEpochNow();
        await secrecyEnableFeature.handler(account.ctx, sent.input);
        assert.deepEqual([resynced, accessEpochNow() > before], [[9], true]);
    });

    it('refuse un code sans ses copies de clés, une clé hors de son rang, un mot de passe faux, sans rien écrire', async () => {
        const account = await serverAccount(202);
        const sent = await enabling(202, true);
        const before = JSON.stringify([account.row(), account.clientKeys, account.identities]);

        await assert.rejects(
            secrecyEnableFeature.handler(account.ctx, {
                ...sent.input,
                identity: { ...sent.identity, recoveryWrapped: undefined }
            }),
            refused('validation')
        );

        await assert.rejects(
            secrecyEnableFeature.handler(account.ctx, { ...sent.input, recovery: undefined }),
            refused('validation')
        );
        await assert.rejects(
            secrecyEnableFeature.handler(account.ctx, {
                ...sent.input,
                clientKey: { ...sent.input.clientKey, kid: 3 }
            }),
            refused('conflict')
        );
        await assert.rejects(
            secrecyEnableFeature.handler(account.ctx, { ...sent.input, proof: { authKey: 'x'.repeat(43) } }),
            refused('auth_invalid')
        );
        // Le mot de passe lui-même n'est pas la forme que ce compte prend.
        await assert.rejects(
            secrecyEnableFeature.handler(account.ctx, { ...sent.input, proof: { password: PASSWORD } }),
            refused('conflict')
        );
        assert.equal(JSON.stringify([account.row(), account.clientKeys, account.identities]), before);
    });
});

describe('secrecy.disable', () => {
    it('rend la DEK et les clés au serveur, oublie le code et la paire de clés', async () => {
        const account = await serverAccount(203);
        const sent = await enabling(203, true);
        await secrecyEnableFeature.handler(account.ctx, sent.input);

        const proof = { sessionKey: sent.device.sessionKey };
        await assert.rejects(
            secrecyDisableFeature.handler(account.ctx, { ...proof, clientKeys: [] }),
            refused('conflict')
        );
        // La clé d'un autre secret ne prouve rien, même avec les bonnes clés.
        await assert.rejects(
            secrecyDisableFeature.handler(account.ctx, { sessionKey: sent.code.sessionKey, clientKeys: [] }),
            refused('auth_invalid')
        );
        assert.equal(account.row().wrap_mode, 'password');

        const key = await surrenderClientKey(deviceCrypto, { userId: 203, kid: 2 }, sent.device.kek, sent.made.wrapped);
        const { status } = await secrecyDisableFeature.handler(account.ctx, {
            ...proof,
            clientKeys: [{ kid: 2, key }]
        });
        assert.deepEqual([status.enabled, status.kdf, status.recovery], [false, null, null]);
        assert.ok(account.ctx.secretKeys.unwrapWithServer(account.row()).equals(DEK));

        const keys = await account.clientKeysOf();
        assert.deepEqual(
            keys.map((k) => [k.kid, k.state, k.wrapped, k.recoveryCopy]),
            [
                [1, 'retiring', null, false],
                [2, 'current', null, false]
            ]
        );
        await sameKey(sent.made.key, await importHeldKey(deviceCrypto, keys[1].held ?? ''));
        // La moitié privée de la paire n'est pas au serveur de la garder.
        assert.deepEqual(account.identities, []);
    });

    it('se refuse au seul détenteur de la clé d’un coffre partagé, et retire son exemplaire dès qu’un autre la tient', async () => {
        const account = await serverAccount(205);
        const sent = await enabling(205, false);
        await secrecyEnableFeature.handler(account.ctx, sent.input);
        const { memberKeys, copies } = account.sealed;
        await memberKeys.seal(40, 'password', 205);
        const keyId = (await memberKeys.insertKey(40, 'password', 2, 205)) ?? 0;
        const copy = { key_id: keyId, workspace_id: 40, sealed: 'M1', sender_key: 'clé', sealed_by: 205 };
        await memberKeys.insertCopy({ ...copy, user_id: 205 });

        const key = await surrenderClientKey(deviceCrypto, { userId: 205, kid: 2 }, sent.device.kek, sent.made.wrapped);
        const input = { sessionKey: sent.device.sessionKey, clientKeys: [{ kid: 2, key }] };
        await assert.rejects(secrecyDisableFeature.handler(account.ctx, input), (error: unknown) => {
            assert.ok(error instanceof FeatureError && error.code === 'conflict');
            assert.match(error.message, /seul membre à détenir la clé de « Mots de passe » dans l’espace « Atelier »/);
            return true;
        });
        assert.equal(account.row().wrap_mode, 'password');
        assert.equal(copies.length, 1);

        await memberKeys.insertCopy({ ...copy, user_id: COLLEAGUE });
        await secrecyDisableFeature.handler(account.ctx, input);
        assert.deepEqual(
            copies.map((c) => c.user_id),
            [COLLEAGUE]
        );
    });
});

describe('secrecy.regenerateRecovery', () => {
    it('passe la DEK, les clés et la paire au nouveau code, sans toucher à l’emballage du mot de passe', async () => {
        const account = await serverAccount(204);
        const sent = await enabling(204, false);
        await secrecyEnableFeature.handler(account.ctx, sent.input);
        assert.equal((await secrecyStatusFeature.handler(account.ctx, {})).status.recovery, null);
        const wrapBefore = [account.row().dek_wrapped, account.row().kdf_salt];

        const recoveryKdf = freshKdf();
        const code = await deviceKeys('NOUVEAUCODE23456', recoveryKdf);
        const recovery = { salt: recoveryKdf.salt, sessionKey: code.sessionKey };
        const proof = { sessionKey: sent.device.sessionKey };
        await assert.rejects(
            secrecyRegenerateRecoveryFeature.handler(account.ctx, { ...proof, recovery, clientKeys: [] }),
            refused('conflict')
        );
        assert.equal(account.row().recovery_wrapped, null);

        const copy = await recoveryCopyOf(
            deviceCrypto,
            { userId: 204, kid: 2 },
            sent.device.kek,
            code.kek,
            sent.made.wrapped
        );
        const clientKeys = [{ kid: 2, recoveryWrapped: copy }];
        // Sans la copie de la paire de clés, rien n'est posé.
        await assert.rejects(
            secrecyRegenerateRecoveryFeature.handler(account.ctx, { ...proof, recovery, clientKeys }),
            refused('conflict')
        );
        assert.equal(account.row().recovery_wrapped, null);
        assert.equal(account.clientKeys[1].recovery_wrapped, null);

        const identityCopy = await rewrapIdentity(
            deviceCrypto,
            204,
            { kek: sent.device.kek, copy: 'password' },
            { kek: code.kek, copy: 'recovery' },
            sent.identity.wrapped
        );
        const { status } = await secrecyRegenerateRecoveryFeature.handler(account.ctx, {
            ...proof,
            recovery,
            clientKeys,
            identity: { recoveryWrapped: identityCopy }
        });
        assert.deepEqual(status.recovery, { scheme: 'session', ...recoveryKdf });
        assert.equal(status.recoveryEnabled, true);
        // Les clés du navigateur dépendent du sel du mot de passe : il n'a pas bougé.
        assert.deepEqual([account.row().dek_wrapped, account.row().kdf_salt], wrapBefore);
        assert.ok(
            account.ctx.secretKeys
                .unwrapWithRecoverySessionKey(account.row(), Buffer.from(code.sessionKey, 'base64url'))
                .equals(DEK)
        );
        assert.equal((await account.clientKeysOf())[1].recoveryCopy, true);
        // Le code neuf rend la paire, la même.
        const pair = await openIdentity(
            deviceCrypto,
            204,
            { kek: code.kek, copy: 'recovery' },
            { publicKey: sent.identity.publicKey, wrapped: account.identities[0].recovery_wrapped ?? '' }
        );
        assert.equal(Buffer.from(pair.publicKey).toString('base64url'), sent.identity.publicKey);
        assert.equal(account.identities[0].wrapped, sent.identity.wrapped);
    });
});

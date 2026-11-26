import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import argon2 from 'argon2';

import type { Database } from '@/db';
import type { WrapState } from '@/db/repos/userSecretKeys';
import type { UserSecretKeyRow } from '@deveye/types';
import { deriveSessionKey, webCryptoProvider } from '@deveye/types/crypto';
import { deviceKeys, freshKdf } from './debug/e2e/device';
import Encryption from './Encryption';
import { CURRENT_KDF_VERSION, SecretKeyService, WrongSecretError } from './SecretKeyService';

const crypt = new Encryption('a'.repeat(32), 'b'.repeat(32));

function serverRow(userId: number, dek: Buffer): UserSecretKeyRow {
    return {
        user_id: userId,
        dek_wrapped: crypt.sealFor('user-dek', dek, `user_secret_keys:dek:${userId}`),
        open_dek_wrapped: null,
        wrap_mode: 'server',
        kdf_salt: null,
        recovery_wrapped: null,
        recovery_salt: null,
        version: 1,
        recovery_version: 1,
        created: 0,
        updated: 0
    };
}

function rowFrom(userId: number, state: WrapState): UserSecretKeyRow {
    return {
        ...serverRow(userId, Buffer.alloc(32, 1)),
        dek_wrapped: state.dekWrapped,
        wrap_mode: state.wrapMode,
        kdf_salt: state.kdfSalt,
        recovery_wrapped: state.recoveryWrapped,
        recovery_salt: state.recoverySalt,
        version: state.version,
        recovery_version: state.recoveryVersion
    };
}

/** Une base factice qui note sur QUELLE connexion chaque écriture a lieu. */
function fakeDb(opts: { failHash?: boolean } = {}): { db: Database; calls: string[] } {
    const calls: string[] = [];
    const repos = (where: string) => ({
        userSecretKeys: { setWrap: async () => void calls.push(`${where}:setWrap`) },
        users: {
            updatePasswordHash: async () => {
                if (opts.failHash) throw new Error('base indisponible');
                calls.push(`${where}:updatePasswordHash`);
            }
        }
    });
    const db = {
        ...repos('outer'),
        transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(repos('tx'))
    } as unknown as Database;
    return { db, calls };
}

describe('SecretKeyService', () => {
    it('le ré-emballage et le hachage du compte passent par la même transaction', async () => {
        const { db, calls } = fakeDb();
        const keys = new SecretKeyService(db, crypt);
        const dek = Buffer.alloc(32, 3);
        const state = await keys.prepareWrapWithPassword(dek, 'nouveau-mot-de-passe', 'none', serverRow(1, dek));
        assert.deepEqual(calls, [], 'préparer ne touche pas à la base');
        await keys.rewrapPasswordAndHash(1, state, 'hash');
        assert.deepEqual(calls, ['tx:setWrap', 'tx:updatePasswordHash']);
    });

    it('un hachage qui échoue fait échouer le tout, sans écriture hors transaction', async () => {
        const { db, calls } = fakeDb({ failHash: true });
        const keys = new SecretKeyService(db, crypt);
        const dek = Buffer.alloc(32, 4);
        const state = await keys.prepareWrapWithPassword(dek, 'nouveau-mot-de-passe', 'none', serverRow(1, dek));
        await assert.rejects(keys.rewrapPasswordAndHash(1, state, 'hash'), /indisponible/);
        assert.ok(!calls.some((c) => c.startsWith('outer:')));
    });

    it('un emballage par mot de passe se rouvre, refuse un mauvais secret, et porte le profil courant', async () => {
        const keys = new SecretKeyService(fakeDb().db, crypt);
        const dek = Buffer.alloc(32, 5);
        const state = await keys.prepareWrapWithPassword(dek, 'un-mot-de-passe', 'none', serverRow(7, dek));
        assert.equal(state.version, CURRENT_KDF_VERSION);
        const row = rowFrom(7, state);
        assert.ok((await keys.unwrapWithPassword(row, 'un-mot-de-passe')).equals(dek));
        await assert.rejects(keys.unwrapWithPassword(row, 'autre'), WrongSecretError);
        assert.equal(keys.needsKdfUpgrade(row), false);
        assert.equal(keys.needsKdfUpgrade({ ...row, version: 1 }), true);
        assert.equal(keys.recoveryKdfOf(row), null);
    });

    it('le code de récupération que l’appareil a tiré rouvre la DEK, par la clé de session qu’il en tire', async () => {
        const keys = new SecretKeyService(fakeDb().db, crypt);
        const dek = Buffer.alloc(32, 6);
        const kdf = freshKdf();
        const code = await deviceKeys('K7H29QXM4ZPTRW8N', kdf);
        const recovery = {
            salt: Buffer.from(kdf.salt, 'base64url'),
            sessionKey: Buffer.from(code.sessionKey, 'base64url')
        };
        const salt = Buffer.alloc(16, 2);
        const row = rowFrom(
            7,
            await keys.prepareWrapWithPassword(dek, 'un-mot-de-passe', recovery, serverRow(7, dek), salt)
        );

        // Le sel du mot de passe est celui que l'appareil a donné : il en tire aussi la clé de ses clés.
        assert.deepEqual(row.kdf_salt, salt);
        assert.deepEqual(keys.recoveryKdfOf(row), { scheme: 'session', ...kdf });
        assert.ok(keys.unwrapWithRecoverySessionKey(row, recovery.sessionKey).equals(dek));
        assert.throws(() => keys.unwrapWithRecoverySessionKey(row, Buffer.alloc(32, 1)), WrongSecretError);
        // Le serveur ne connaît pas le code : rien d'autre que cette clé n'ouvre la copie.
        await assert.rejects(keys.unwrapWithRecovery(row, 'AAAA-AAAA-AAAA-AAAA'), WrongSecretError);

        // Changer de mot de passe garde la copie telle quelle ; la retirer la retire.
        const kept = rowFrom(7, await keys.prepareWrapWithPassword(dek, 'un-autre', 'keep', row));
        assert.ok(keys.unwrapWithRecoverySessionKey(kept, recovery.sessionKey).equals(dek));
        assert.equal(keys.recoveryKdfOf(rowFrom(7, await keys.prepareWrapWithPassword(dek, 'x', 'none', row))), null);
        assert.equal(keys.recoveryKdfOf(rowFrom(7, keys.serverWrap(7, dek))), null);
    });

    /**
     * Le vecteur du banc (`client/src/crypto/argon2Vectors.ts`) : ce mot de
     * passe et ce sel donnent cette clé de session, que le navigateur tire de
     * son côté (`client/src/crypto/sessionKey.test.ts` l'attend aussi).
     */
    const PASSWORD = 'correct horse battery staple';
    const SALT = Buffer.from('000102030405060708090a0b0c0d0e0f', 'hex');
    const SESSION_KEY = Buffer.from('ce4c41c968847bd15c1aa88566a688ead0c38fe221c4bcee23bb56c0f46c698a', 'hex');

    function sessionRow(dek: Buffer): UserSecretKeyRow {
        return {
            ...serverRow(7, dek),
            dek_wrapped: Encryption.encryptWithKey(SESSION_KEY, dek),
            wrap_mode: 'password',
            kdf_salt: SALT,
            version: 3
        };
    }

    it('la clé de session qu’un navigateur tire du mot de passe ouvre la ligne, sans le mot de passe', async () => {
        const keys = new SecretKeyService(fakeDb().db, crypt);
        const dek = Buffer.alloc(32, 8);
        const row = sessionRow(dek);

        assert.deepEqual(keys.kdfOf(row), {
            scheme: 'session',
            salt: SALT.toString('base64url'),
            memoryKiB: 65_536,
            iterations: 3,
            parallelism: 1
        });
        assert.ok(keys.unwrapWithSessionKey(row, SESSION_KEY).equals(dek));
        // Le serveur, quand il tient encore le mot de passe, arrive à la même clé.
        assert.ok((await keys.unwrapWithPassword(row, PASSWORD)).equals(dek));
        assert.equal(keys.needsKdfUpgrade(row), false);

        assert.throws(() => keys.unwrapWithSessionKey(row, Buffer.alloc(32, 1)), WrongSecretError);
        assert.throws(() => keys.unwrapWithSessionKey(row, Buffer.alloc(32)), WrongSecretError);
        assert.throws(() => keys.unwrapWithSessionKey(row, Buffer.alloc(16, 1)), WrongSecretError);
    });

    it('un emballage neuf est sous clé de session, et dit à l’appareil comment la tirer', async () => {
        const keys = new SecretKeyService(fakeDb().db, crypt);
        const dek = Buffer.alloc(32, 9);
        const state = await keys.prepareWrapWithPassword(dek, 'un-mot-de-passe', 'none', serverRow(7, dek));
        const row = rowFrom(7, state);
        const kdf = keys.kdfOf(row);
        assert.equal(kdf?.scheme, 'session');
        if (kdf?.scheme !== 'session') return;

        // Ce qu'un appareil fait de `kdf` : Argon2id, puis la clé de session.
        const master = await argon2.hash('un-mot-de-passe', {
            type: argon2.argon2id,
            raw: true,
            hashLength: 32,
            salt: Buffer.from(kdf.salt, 'base64url'),
            memoryCost: kdf.memoryKiB,
            timeCost: kdf.iterations,
            parallelism: kdf.parallelism
        });
        const sessionKey = Buffer.from(await deriveSessionKey(webCryptoProvider(), new Uint8Array(master)));
        assert.ok(keys.unwrapWithSessionKey(row, sessionKey).equals(dek));
    });

    it('une ligne d’avant ne s’ouvre que par le mot de passe, et monte en gardant son code de récupération', async () => {
        const { db, calls } = fakeDb();
        const keys = new SecretKeyService(db, crypt);
        const dek = Buffer.alloc(32, 4);
        const legacyKey = async (secret: string): Promise<Buffer> =>
            argon2.hash(secret, {
                type: argon2.argon2id,
                raw: true,
                hashLength: 32,
                salt: SALT,
                memoryCost: 65_536,
                timeCost: 3,
                parallelism: 1
            });
        const legacy: UserSecretKeyRow = {
            ...serverRow(7, dek),
            dek_wrapped: Encryption.encryptWithKey(await legacyKey(PASSWORD), dek),
            wrap_mode: 'password',
            kdf_salt: SALT,
            version: 2,
            recovery_wrapped: Encryption.encryptWithKey(await legacyKey('K7H29QXM4ZPTRW8N'), dek),
            recovery_salt: SALT,
            recovery_version: 2
        };

        assert.deepEqual(keys.kdfOf(legacy), { scheme: 'legacy' });
        assert.deepEqual(keys.recoveryKdfOf(legacy), { scheme: 'legacy' });
        assert.throws(
            () => keys.unwrapWithRecoverySessionKey(legacy, SESSION_KEY),
            /No recovery code under a session key/
        );
        assert.equal(keys.needsKdfUpgrade(legacy), true);
        assert.throws(() => keys.unwrapWithSessionKey(legacy, SESSION_KEY), /not wrapped by a session key/);
        assert.ok((await keys.unwrapWithPassword(legacy, PASSWORD)).equals(dek));

        const state = await keys.prepareWrapWithPassword(dek, PASSWORD, 'keep', legacy);
        const raised = rowFrom(7, state);
        assert.equal(keys.kdfOf(raised)?.scheme, 'session');
        assert.ok((await keys.unwrapWithPassword(raised, PASSWORD)).equals(dek));
        assert.ok((await keys.unwrapWithRecovery(raised, 'K7H2-9QXM-4ZPT-RW8N')).equals(dek));
        assert.deepEqual(calls, []);
    });

    it('une ligne sous clé serveur n’a rien à dire à l’appareil', () => {
        const keys = new SecretKeyService(fakeDb().db, crypt);
        assert.equal(keys.kdfOf(serverRow(7, Buffer.alloc(32, 3))), null);
    });

    it('la DEK serveur ne s’ouvre que pour sa propre ligne', () => {
        const keys = new SecretKeyService(fakeDb().db, crypt);
        const dek = Buffer.alloc(32, 6);
        const row = serverRow(1, dek);
        assert.ok(keys.unwrapWithServer(row).equals(dek));
        // Le même blob recopié sur la ligne d'un autre compte.
        assert.throws(() => keys.unwrapWithServer({ ...row, user_id: 2 }), /failed to decrypt/);
    });
});

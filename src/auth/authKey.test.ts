import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { hashPassword } from './argon';
import {
    authKdf,
    authKeyOfPassword,
    hashAuthKey,
    loadAuthSalt,
    setAuthSalt,
    verifyAccountPassword,
    verifyAuthKey
} from './authKey';

const SALT = Buffer.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
const PASSWORD = 'correct horse battery staple';
/** Le même vecteur que `@deveye/types` (`crypto/account.test.ts`) : ce qu'un appareil envoie pour ce mot de passe. */
const AUTH_KEY = 'oOK_H-0SV7R-7ZwpAzLfZUHeX1smnOqtH-05L55FN4w';

beforeEach(() => setAuthSalt(SALT));
afterEach(() => setAuthSalt(null));

describe('la clé de connexion', () => {
    it('est celle que l’appareil tire du même mot de passe, sous le sel de l’instance', async () => {
        assert.deepEqual(authKdf(), {
            salt: 'AAECAwQFBgcICQoLDA0ODw',
            memoryKiB: 65_536,
            iterations: 3,
            parallelism: 1
        });
        assert.equal(await authKeyOfPassword(PASSWORD), AUTH_KEY);
        const hash = await hashAuthKey(AUTH_KEY);
        assert.ok(await verifyAuthKey(hash, AUTH_KEY));
        assert.ok(!(await verifyAuthKey(hash, PASSWORD)), 'le mot de passe lui-même ne vaut pas sa clé');
    });

    it('refuse de démarrer sans le sel de l’instance', async () => {
        setAuthSalt(null);
        await assert.rejects(loadAuthSalt({ get: async () => null }), /sel de connexion/);
        await assert.rejects(loadAuthSalt({ get: async () => Buffer.alloc(8) }), /sel de connexion/);
        assert.throws(() => authKdf(), /pas chargé/);
        await loadAuthSalt({ get: async () => SALT });
        assert.equal(authKdf().salt, 'AAECAwQFBgcICQoLDA0ODw');
    });
});

describe('le mot de passe d’un compte, reçu tel quel', () => {
    const noWrite = {
        setAuthKeyHash: async () => {
            throw new Error('rien à écrire');
        }
    };

    it('se vérifie par sa clé pour un compte passé à la clé', async () => {
        const row = { id: 1, password_hash: await hashAuthKey(AUTH_KEY), auth_scheme: 'key' as const };
        assert.ok(await verifyAccountPassword(noWrite, row, PASSWORD));
        assert.ok(!(await verifyAccountPassword(noWrite, row, 'un autre')));
    });

    it('fait passer à la clé un compte d’avant, mais pas sur un mot de passe faux', async () => {
        const row = { id: 2, password_hash: await hashPassword(PASSWORD), auth_scheme: 'password' as const };
        const written: [number, string][] = [];
        const users = { setAuthKeyHash: async (id: number, hash: string) => void written.push([id, hash]) };
        assert.ok(!(await verifyAccountPassword(users, row, 'un autre')));
        assert.deepEqual(written, []);
        assert.ok(await verifyAccountPassword(users, row, PASSWORD));
        assert.equal(written.length, 1);
        assert.equal(written[0][0], 2);
        assert.ok(await verifyAuthKey(written[0][1], AUTH_KEY));
    });
});

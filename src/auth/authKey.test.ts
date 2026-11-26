import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { authKdf, authKeyOfPassword, hashAuthKey, loadAuthSalt, setAuthSalt, verifyAuthKey } from './authKey';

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

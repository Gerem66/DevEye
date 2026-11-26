import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { authMigration } from './authMigration';

const key = { authScheme: 'key' as const };
const password = { authScheme: 'password' as const };

describe('le passage des comptes à la clé de connexion', () => {
    it('compte ceux qui doivent encore se connecter une fois', () => {
        const several = authMigration([key, password, password, key]);
        assert.equal(several.left, 2);
        assert.match(several.text, /2 comptes doivent encore se connecter une fois, sur 4/);

        const one = authMigration([password, key]);
        assert.equal(one.left, 1);
        assert.match(one.text, /1 compte doit encore se connecter une fois, sur 2/);
    });

    it('dit quand le renvoi du mot de passe ne sert plus', () => {
        const done = authMigration([key, key]);
        assert.equal(done.left, 0);
        assert.match(done.text, /tous les comptes y sont passés/);
        assert.match(done.text, /ne sert plus/);
    });
});

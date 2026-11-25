import assert from 'node:assert/strict';
import nodeCrypto from 'node:crypto';
import { describe, it } from 'node:test';

import { fromHex, toHex, type Argon2Params, type Bytes } from '@deveye/types/crypto';
import argon2 from 'argon2';

import { argon2idHere } from './argon2Core';
import { ARGON2_PASSWORD, ARGON2_SALT_HEX, ARGON2_VECTORS } from './argon2Vectors';

/** Le serveur dérive avec node-argon2 : c'est lui que le navigateur doit égaler, octet pour octet. */
async function server(password: string, salt: Bytes, params: Argon2Params): Promise<string> {
    const hash = await argon2.hash(password, {
        type: argon2.argon2id,
        raw: true,
        salt: Buffer.from(salt),
        hashLength: params.hashLength,
        memoryCost: params.memoryKiB,
        timeCost: params.iterations,
        parallelism: params.parallelism
    });
    return hash.toString('hex');
}

describe('Argon2id du navigateur', () => {
    it('donne sous chaque profil ce que le serveur donne, et ce que le banc attend', async () => {
        const salt = fromHex(ARGON2_SALT_HEX)!;
        for (const vector of ARGON2_VECTORS) {
            const here = toHex(await argon2idHere(ARGON2_PASSWORD, salt, vector.params));
            assert.equal(here, await server(ARGON2_PASSWORD, salt, vector.params), vector.id);
            assert.equal(here, vector.hashHex, vector.id);
        }
    });

    it('suit le serveur sur des mots de passe et des sels quelconques', async () => {
        const light: Argon2Params = { memoryKiB: 1024, iterations: 2, parallelism: 1, hashLength: 32 };
        const passwords = ['a', 'é🔐 mot de passe', ' espaces autour ', 'x'.repeat(300)];
        for (const password of passwords) {
            const salt: Bytes = new Uint8Array(nodeCrypto.randomBytes(16));
            assert.equal(toHex(await argon2idHere(password, salt, light)), await server(password, salt, light));
        }
    });
});

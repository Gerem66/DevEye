import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { webCryptoProvider } from '@deveye/types/crypto';
import { pureProvider } from '@deveye/types/crypto/pure';

import { argon2idHere } from '@/crypto/argon2Core';
import { runCryptoBench } from './cryptoBench';

const now = (): number => performance.now();

describe('le banc de chiffrement', () => {
    it('mesure un navigateur qui a WebCrypto : tout passe, la clé change d’onglet, Argon2 égale le serveur', async () => {
        const report = await runCryptoBench({ provider: webCryptoProvider(), argon2id: argon2idHere, now });
        assert.equal(report.provider, 'webcrypto');
        assert.deepEqual(
            report.checks.filter((check) => !check.ok),
            []
        );
        assert.deepEqual(
            report.argon2.map((run) => [run.id, run.matches, run.ms !== null]),
            [
                ['standard', true, true],
                ['light', true, true]
            ]
        );
        assert.deepEqual(
            report.timings.map((timing) => timing.id),
            ['seal', 'open', 'hkdf', 'x25519']
        );
        assert.ok(report.timings.every((timing) => timing.ms >= 0));
        assert.equal(report.tabs, 'usable');
    });

    it('mesure le repli de la même façon', async () => {
        const report = await runCryptoBench({ provider: pureProvider(), argon2id: argon2idHere, now });
        assert.equal(report.provider, 'pure');
        assert.deepEqual(
            report.checks.filter((check) => !check.ok),
            []
        );
        assert.equal(report.tabs, 'usable');
    });

    it('rapporte une dérivation qui échoue ou qui diffère, sans s’arrêter', async () => {
        const report = await runCryptoBench({
            provider: webCryptoProvider(),
            now,
            argon2id: async (_password, _salt, params) => {
                if (params.iterations === 1) throw new Error('mémoire refusée');
                return new Uint8Array(32);
            }
        });
        assert.deepEqual(
            report.argon2.map((run) => [run.id, run.matches, run.ms === null, run.error ?? '']),
            [
                ['standard', false, false, ''],
                ['light', false, true, 'mémoire refusée']
            ]
        );
        assert.equal(report.timings.length, 4);
    });
});

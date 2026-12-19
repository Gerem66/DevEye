import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import fc from 'fast-check';

import { sha256hex } from '@/Utils/hash';

import { authenticateDevice, LAPSED_TOKEN_SEEN_WITHIN_SECONDS } from './deviceAuth';
import { fakeDeviceDb, fakeDeviceToken } from './deviceAuth.fake';

/**
 * Le jeton arrive du réseau : n'importe qui peut présenter n'importe quoi à la
 * socket des agents. Rien de ce qui n'est pas signé par nous ne passe, et un
 * jeton expiré ne passe que pour une machine vue récemment.
 */

const DEVICE = '11111111-1111-4111-8111-111111111111';
const DAY = 86_400;
const BASE64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const now = () => Math.floor(Date.now() / 1000);

const segment = (value: unknown) => Buffer.from(JSON.stringify(value) ?? 'null').toString('base64url');
const claims = fc.record(
    {
        sub: fc.oneof(fc.constant(DEVICE), fc.string()),
        oid: fc.oneof(fc.integer(), fc.string(), fc.constant(null)),
        iss: fc.constantFrom('deveye', 'other'),
        aud: fc.constantFrom('deveye-agent', 'deveye-client'),
        exp: fc.oneof(fc.integer(), fc.string(), fc.constant(null))
    },
    { requiredKeys: [] }
);
/** Une chaîne quelconque, ou trois segments qui ont la forme d'un jeton sans en porter la signature. */
const notOurs = fc.oneof(
    fc.string(),
    fc
        .tuple(fc.constantFrom('HS256', 'none', 'RS256'), claims, fc.string({ unit: fc.constantFrom(...BASE64URL) }))
        .map(([alg, payload, signature]) => `${segment({ alg, typ: 'JWT' })}.${segment(payload)}.${signature}`)
);

describe('authenticateDevice', () => {
    it('ce que nous n’avons pas signé est refusé sans lever, quoi que dise la ligne', async () => {
        await fc.assert(
            fc.asyncProperty(notOurs, async (raw) => {
                const db = fakeDeviceDb({
                    id: DEVICE,
                    token_hash: sha256hex(raw),
                    token_hash_prev: null,
                    last_seen: now()
                });
                assert.equal(await authenticateDevice(db, raw, { renewsLapsed: true }), null);
            })
        );
    });

    it('un jeton authentique dont un caractère change est refusé, expiré ou non', async () => {
        const tokens = [await fakeDeviceToken(DEVICE, 20 * DAY), await fakeDeviceToken(DEVICE, -DAY)];
        await fc.assert(
            fc.asyncProperty(fc.constantFrom(...tokens), fc.nat(), fc.nat(), async (token, at, shift) => {
                const index = at % token.length;
                if (token[index] === '.') return;
                const other = BASE64URL[(BASE64URL.indexOf(token[index]) + 1 + (shift % 63)) % 64];
                const altered = token.slice(0, index) + other + token.slice(index + 1);
                const db = fakeDeviceDb({
                    id: DEVICE,
                    token_hash: sha256hex(token),
                    token_hash_prev: null,
                    last_seen: now()
                });
                assert.equal(await authenticateDevice(db, altered, { renewsLapsed: true }), null);
            })
        );
    });

    it('un jeton expiré ne passe que pour une machine vue depuis moins de sept jours, devant qui le remplace', async () => {
        // Une marge autour de la borne : l'horloge avance entre le tirage et la lecture.
        const seenAgo = fc.oneof(
            fc.constant(null),
            fc.integer({ min: 0, max: LAPSED_TOKEN_SEEN_WITHIN_SECONDS - 120 }),
            fc.integer({ min: LAPSED_TOKEN_SEEN_WITHIN_SECONDS + 120, max: 90 * DAY })
        );
        await fc.assert(
            fc.asyncProperty(fc.integer({ min: 60, max: 90 * DAY }), seenAgo, async (expiredFor, ago) => {
                const token = await fakeDeviceToken(DEVICE, -expiredFor);
                const db = fakeDeviceDb({
                    id: DEVICE,
                    token_hash: sha256hex(token),
                    token_hash_prev: null,
                    last_seen: ago === null ? null : now() - ago
                });
                const expected = ago !== null && ago < LAPSED_TOKEN_SEEN_WITHIN_SECONDS;
                assert.equal((await authenticateDevice(db, token, { renewsLapsed: true })) !== null, expected);
                assert.equal(await authenticateDevice(db, token), null);
            })
        );
    });
});

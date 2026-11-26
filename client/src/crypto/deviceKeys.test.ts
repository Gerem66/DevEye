import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { SecrecyStatus } from '@deveye/types';
import { fromHex, toBase64Url } from '@deveye/types/crypto';

import { argon2idHere } from './argon2Core';
import { ARGON2_PASSWORD, ARGON2_SALT_HEX } from './argon2Vectors';
import { deviceKeysOf, unlockAtLogin, unlockSession, type DeriveKeys, type UnlockConnection } from './deviceKeys';

/**
 * Le vecteur du serveur (`src/Services/SecretKeyService.test.ts`) : ce mot de
 * passe et ce sel y donnent cette clé de session. Le navigateur doit tirer la
 * même, sans quoi il n'ouvre rien.
 */
const SESSION_KEY = 'zkxByWiEe9FcGqiFZqaI6tDDj-IhxLzuI7tWwPRsaYo';
const KDF = {
    scheme: 'session' as const,
    salt: toBase64Url(fromHex(ARGON2_SALT_HEX)!),
    memoryKiB: 65_536,
    iterations: 3,
    parallelism: 1
};

const derive: DeriveKeys = (secret, kdf) => deviceKeysOf(secret, kdf, argon2idHere);

const status = (kdf: SecrecyStatus['kdf']): SecrecyStatus => ({
    enabled: kdf !== null,
    unlocked: false,
    recoveryEnabled: false,
    kdf,
    recovery: null,
    reAuthInterval: null,
    unlockedUntil: null
});

/** Un refus du serveur, tel que la socket le lève. */
const refusal = (code: string): Error => Object.assign(new Error('refus'), { code });

/** Une socket de papier : un statut par lecture, et ce que le déverrouillage a reçu. */
function connection(statuses: SecrecyStatus[], refuseFirst?: string) {
    const sent: unknown[] = [];
    let reads = 0;
    const conn = {
        send: (command: string, input: unknown) => {
            if (command === 'secrecy.status') {
                const current = statuses[Math.min(reads, statuses.length - 1)];
                reads += 1;
                return Promise.resolve({ status: current });
            }
            sent.push(input);
            if (refuseFirst && sent.length === 1) return Promise.reject(refusal(refuseFirst));
            return Promise.resolve({ status: statuses[statuses.length - 1] });
        }
    } as unknown as UnlockConnection;
    return { conn, sent };
}

describe('les clés tirées du mot de passe', () => {
    it('donnent la clé de session que le serveur tire du même mot de passe, et une clé qui reste ici', async () => {
        const keys = await derive(ARGON2_PASSWORD, KDF);
        assert.equal(keys.sessionKey, SESSION_KEY);
        assert.equal(typeof keys.kek, 'object');
        assert.notEqual((await derive(`${ARGON2_PASSWORD} `, KDF)).sessionKey, SESSION_KEY);
    });

    it('part seule au déverrouillage : le mot de passe reste dans le navigateur', async () => {
        const { conn, sent } = connection([status(KDF)]);
        const keys = await unlockSession(conn, ARGON2_PASSWORD, derive);
        assert.deepEqual(sent, [{ sessionKey: SESSION_KEY }]);
        assert.equal(keys?.sessionKey, SESSION_KEY);
    });

    it('ne déverrouille rien, et ne rend rien, sans chiffrement par mot de passe', async () => {
        const { conn, sent } = connection([status(null)]);
        assert.equal(await unlockSession(conn, ARGON2_PASSWORD, derive), null);
        assert.deepEqual(sent, []);
    });

    it('cède la place au mot de passe pour un compte d’avant, une fois, puis tire les clés du compte monté', async () => {
        const { conn, sent } = connection([status({ scheme: 'legacy' }), status(KDF)]);
        const keys = await unlockSession(conn, ARGON2_PASSWORD, derive);
        assert.deepEqual(sent, [{ password: ARGON2_PASSWORD }, { sessionKey: SESSION_KEY }]);
        assert.equal(keys?.sessionKey, SESSION_KEY);
    });

    it('relit le statut quand le compte vient de monter ailleurs, et renvoie la clé', async () => {
        const { conn, sent } = connection([status({ scheme: 'legacy' }), status(KDF)], 'conflict');
        await unlockSession(conn, ARGON2_PASSWORD, derive);
        assert.deepEqual(sent, [{ password: ARGON2_PASSWORD }, { sessionKey: SESSION_KEY }]);
    });

    it('ne s’acharne pas : un second refus, un refus d’une autre sorte ou un compte qui ne monte pas remontent', async () => {
        const wrong = connection([status(KDF)], 'auth_invalid');
        await assert.rejects(unlockSession(wrong.conn, 'faux', derive), { code: 'auth_invalid' });
        assert.equal(wrong.sent.length, 1);

        const twice = connection([status({ scheme: 'legacy' })]);
        twice.conn.send = ((command: string) =>
            command === 'secrecy.status'
                ? Promise.resolve({ status: status({ scheme: 'legacy' }) })
                : Promise.reject(refusal('conflict'))) as UnlockConnection['send'];
        await assert.rejects(unlockSession(twice.conn, 'x', derive), { code: 'conflict' });

        const stuck = connection([status({ scheme: 'legacy' })]);
        await assert.rejects(unlockSession(stuck.conn, 'x', derive), /clé de session/);
        assert.deepEqual(stuck.sent, [{ password: 'x' }]);
    });
});

describe('le déverrouillage à la connexion', () => {
    it('ouvre de lui-même la session qui vient de s’ouvrir verrouillée, et rend les clés', async () => {
        const { conn, sent } = connection([status(KDF)]);
        assert.equal((await unlockAtLogin(conn, ARGON2_PASSWORD, derive))?.sessionKey, SESSION_KEY);
        assert.deepEqual(sent, [{ sessionKey: SESSION_KEY }]);
    });

    it('ne fait rien pour un compte sans chiffrement par mot de passe', async () => {
        const { conn, sent } = connection([status(null)]);
        assert.equal(await unlockAtLogin(conn, ARGON2_PASSWORD, derive), null);
        assert.deepEqual(sent, []);
    });

    it('ne fait rien pour qui redemande son mot de passe à chaque action', async () => {
        const { conn, sent } = connection([{ ...status(KDF), reAuthInterval: 0 }]);
        assert.equal(await unlockAtLogin(conn, ARGON2_PASSWORD, derive), null);
        assert.deepEqual(sent, []);
    });

    it('rouvre une session qu’un autre onglet tient ouverte : celui-ci n’a pas encore ses clés', async () => {
        const { conn, sent } = connection([{ ...status(KDF), unlocked: true }]);
        assert.ok(await unlockAtLogin(conn, ARGON2_PASSWORD, derive));
        assert.deepEqual(sent, [{ sessionKey: SESSION_KEY }]);
    });
});

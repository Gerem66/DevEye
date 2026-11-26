import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { SecrecyStatus } from '@deveye/types';
import { fromHex, toBase64Url } from '@deveye/types/crypto';

import { argon2idHere } from './argon2Core';
import { ARGON2_PASSWORD, ARGON2_SALT_HEX } from './argon2Vectors';
import { sessionKeyOf, unlockAtLogin, unlockSession, type UnlockConnection } from './sessionKey';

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

const derive: typeof sessionKeyOf = (password, kdf) => sessionKeyOf(password, kdf, argon2idHere);

const status = (kdf: SecrecyStatus['kdf']): SecrecyStatus => ({
    enabled: kdf !== null,
    unlocked: false,
    recoveryEnabled: false,
    kdf,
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

describe('la clé de session', () => {
    it('est celle que le serveur tire du même mot de passe', async () => {
        assert.equal(await derive(ARGON2_PASSWORD, KDF), SESSION_KEY);
        assert.notEqual(await derive(`${ARGON2_PASSWORD} `, KDF), SESSION_KEY);
    });

    it('part seule au déverrouillage : le mot de passe reste dans le navigateur', async () => {
        const { conn, sent } = connection([status(KDF)]);
        await unlockSession(conn, ARGON2_PASSWORD, derive);
        assert.deepEqual(sent, [{ sessionKey: SESSION_KEY }]);
    });

    it('cède la place au mot de passe pour un compte d’avant, une fois', async () => {
        const { conn, sent } = connection([status({ scheme: 'legacy' })]);
        await unlockSession(conn, ARGON2_PASSWORD, derive);
        assert.deepEqual(sent, [{ password: ARGON2_PASSWORD }]);
    });

    it('relit le statut quand le compte vient de monter, et renvoie la clé', async () => {
        const { conn, sent } = connection([status({ scheme: 'legacy' }), status(KDF)], 'conflict');
        await unlockSession(conn, ARGON2_PASSWORD, derive);
        assert.deepEqual(sent, [{ password: ARGON2_PASSWORD }, { sessionKey: SESSION_KEY }]);
    });

    it('ne s’acharne pas : un second refus, ou un refus d’une autre sorte, remonte', async () => {
        const wrong = connection([status(KDF)], 'auth_invalid');
        await assert.rejects(unlockSession(wrong.conn, 'faux', derive), { code: 'auth_invalid' });
        assert.equal(wrong.sent.length, 1);

        const twice = connection([status({ scheme: 'legacy' })]);
        twice.conn.send = ((command: string) =>
            command === 'secrecy.status'
                ? Promise.resolve({ status: status({ scheme: 'legacy' }) })
                : Promise.reject(refusal('conflict'))) as UnlockConnection['send'];
        await assert.rejects(unlockSession(twice.conn, 'x', derive), { code: 'conflict' });
    });
});

describe('le déverrouillage à la connexion', () => {
    it('ouvre de lui-même la session qui vient de s’ouvrir verrouillée', async () => {
        const { conn, sent } = connection([status(KDF)]);
        assert.equal(await unlockAtLogin(conn, ARGON2_PASSWORD, derive), true);
        assert.deepEqual(sent, [{ sessionKey: SESSION_KEY }]);
    });

    it('ne fait rien pour un compte sans chiffrement par mot de passe', async () => {
        const { conn, sent } = connection([status(null)]);
        assert.equal(await unlockAtLogin(conn, ARGON2_PASSWORD, derive), false);
        assert.deepEqual(sent, []);
    });

    it('ne fait rien pour qui redemande son mot de passe à chaque action', async () => {
        const { conn, sent } = connection([{ ...status(KDF), reAuthInterval: 0 }]);
        assert.equal(await unlockAtLogin(conn, ARGON2_PASSWORD, derive), false);
        assert.deepEqual(sent, []);
    });

    it('ne renvoie rien à une session déjà ouverte', async () => {
        const { conn, sent } = connection([{ ...status(KDF), unlocked: true }]);
        assert.equal(await unlockAtLogin(conn, ARGON2_PASSWORD, derive), true);
        assert.deepEqual(sent, []);
    });
});

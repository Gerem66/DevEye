import assert from 'node:assert/strict';
import { describe, it, type TestContext } from 'node:test';

import { signDeviceToken, verifyDeviceToken, type DeviceClaims } from '@/auth/jwt';
import type { Database } from '@/db';
import { sha256hex } from '@/Utils/hash';

import { authenticateDevice } from './deviceAuth';
import { reviewWhileOpen, sessionToken, TOKEN_REVIEW_MS, type SessionToken } from './tokenRotation';

/**
 * Le jeton d'un appareil le long d'une session : remplacé à la connexion
 * quand il est dû, puis sur la session ouverte, sans jamais couper la machine
 * ni écraser un jeton posé par un autre.
 */

const DEVICE = '11111111-1111-4111-8111-111111111111';
const OWNER = 7;
const DAY = 86_400;
const START_MS = Date.UTC(2026, 0, 1);

async function setup(
    t: TestContext,
    opts: { age?: number; presented?: 'current' | 'previous'; replaced?: string } = {}
) {
    t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: START_MS });
    const initial = await signDeviceToken(DEVICE, OWNER);
    const claims = (await verifyDeviceToken(initial)) as DeviceClaims;
    t.mock.timers.tick((opts.age ?? 0) * DAY * 1000);

    const presented = opts.presented ?? 'current';
    const row: { id: string; token_hash: string; token_hash_prev: string | null } =
        presented === 'current'
            ? { id: DEVICE, token_hash: sha256hex(initial), token_hash_prev: opts.replaced ?? null }
            : { id: DEVICE, token_hash: 'never-received', token_hash_prev: sha256hex(initial) };
    const sent: string[] = [];
    const logs: string[] = [];
    const faults = { write: 0, send: 0 };
    const token = sessionToken(
        {
            devices: {
                rotateTokenHash: async (_id, expected, current, previous) => {
                    if (faults.write-- > 0) throw new Error('base injoignable');
                    if (row.token_hash !== expected) return false;
                    row.token_hash = current;
                    row.token_hash_prev = previous;
                    return true;
                },
                clearPreviousTokenHash: async () => {
                    row.token_hash_prev = null;
                }
            },
            send: (value) => {
                if (faults.send-- > 0) throw new Error('socket fermée');
                sent.push(value);
            },
            log: { warn: (_obj, msg) => logs.push(msg), info: (msg) => logs.push(msg) }
        },
        { ...row },
        claims,
        presented
    );
    const reconnect = (value: string) =>
        authenticateDevice({ devices: { findById: async () => row } } as unknown as Database, value);
    /** Une revue par heure pendant `days` jours, comme la session ouverte la mène. */
    const stayOpen = async (days: number) => {
        for (let hour = 0; hour < days * 24; hour++) {
            t.mock.timers.tick(TOKEN_REVIEW_MS);
            await token.review();
        }
    };
    return { initial, row, sent, logs, faults, token, reconnect, stayOpen };
}

describe('le jeton à la connexion', () => {
    it('reste tel quel tant qu’il a de la marge, et l’ancien condensé tombe', async (t) => {
        const s = await setup(t, { age: 10, replaced: 'older' });
        await s.token.settle();
        assert.deepEqual(s.sent, []);
        assert.deepEqual([s.row.token_hash, s.row.token_hash_prev], [sha256hex(s.initial), null]);
    });

    it('est remplacé quand il approche de sa fin, l’ancien restant accepté', async (t) => {
        const s = await setup(t, { age: 24 });
        await s.token.settle();
        assert.equal(s.sent.length, 1);
        assert.deepEqual(
            [s.row.token_hash, s.row.token_hash_prev],
            [sha256hex(s.sent[0] as string), sha256hex(s.initial)]
        );
        assert.equal((await s.reconnect(s.sent[0] as string))?.presented, 'current');
        assert.equal((await s.reconnect(s.initial))?.presented, 'previous');
    });

    it('est remplacé quand l’agent présente encore l’ancien, même avec de la marge', async (t) => {
        const s = await setup(t, { age: 1, presented: 'previous' });
        await s.token.settle();
        assert.equal(s.sent.length, 1);
        assert.deepEqual(
            [s.row.token_hash, s.row.token_hash_prev],
            [sha256hex(s.sent[0] as string), sha256hex(s.initial)]
        );
    });
});

describe('le jeton sur une session qui reste ouverte', () => {
    it('une machine connectée soixante jours sans se reconnecter tient toujours un jeton accepté', async (t) => {
        const s = await setup(t);
        await s.token.settle();
        await s.stayOpen(60);
        assert.equal(s.sent.length, 2);
        assert.equal(await s.reconnect(s.initial), null);
        assert.equal((await s.reconnect(s.sent[1] as string))?.presented, 'current');
    });

    it('n’est remplacé qu’une fois par échéance', async (t) => {
        const s = await setup(t, { age: 22 });
        await s.token.settle();
        await s.stayOpen(2);
        assert.equal(s.sent.length, 1);
        await s.stayOpen(20);
        assert.equal(s.sent.length, 1);
    });

    it('une écriture en échec se retente à la revue suivante', async (t) => {
        const s = await setup(t, { age: 24 });
        s.faults.write = 1;
        await s.token.review();
        assert.deepEqual(s.sent, []);
        assert.equal(s.row.token_hash, sha256hex(s.initial));
        await s.token.review();
        assert.equal(s.sent.length, 1);
        assert.ok(s.logs.includes('Device token rotation failed (socket kept open)'));
    });

    it('un envoi perdu laisse l’agent avec son jeton, toujours accepté, et la revue suivante le remplace', async (t) => {
        const s = await setup(t, { age: 24 });
        s.faults.send = 1;
        await s.token.review();
        assert.deepEqual(s.sent, []);
        assert.equal((await s.reconnect(s.initial))?.presented, 'previous');
        await s.token.review();
        assert.equal(s.sent.length, 1);
        assert.equal((await s.reconnect(s.sent[0] as string))?.presented, 'current');
        assert.equal((await s.reconnect(s.initial))?.presented, 'previous');
    });

    it('n’écrase pas le jeton d’une machine reliée de nouveau entre-temps', async (t) => {
        const s = await setup(t, { age: 24 });
        s.row.token_hash = 'relinked';
        s.row.token_hash_prev = null;
        await s.token.review();
        await s.token.review();
        assert.deepEqual(s.sent, []);
        assert.deepEqual([s.row.token_hash, s.row.token_hash_prev], ['relinked', null]);
        assert.equal(s.logs.filter((line) => line.includes('changed since this session opened')).length, 1);
    });
});

describe('la revue d’une session', () => {
    function socket() {
        const listeners: (() => void)[] = [];
        return {
            OPEN: 1,
            readyState: 1,
            on: (_event: 'close', listener: () => void) => listeners.push(listener),
            close() {
                this.readyState = 3;
                for (const listener of listeners) listener();
            }
        };
    }
    function counted() {
        let reviews = 0;
        const token: SessionToken = {
            settle: async () => undefined,
            review: async () => {
                reviews++;
            }
        };
        return { token, reviews: () => reviews };
    }

    it('passe toutes les heures, et s’arrête à la fermeture', (t) => {
        t.mock.timers.enable({ apis: ['setInterval'] });
        const s = socket();
        const c = counted();
        reviewWhileOpen(s, c.token);
        t.mock.timers.tick(3 * TOKEN_REVIEW_MS);
        assert.equal(c.reviews(), 3);
        s.close();
        t.mock.timers.tick(3 * TOKEN_REVIEW_MS);
        assert.equal(c.reviews(), 3);
    });

    it('ne revoit pas une session remplacée, dont la fermeture n’est pas encore constatée', (t) => {
        t.mock.timers.enable({ apis: ['setInterval'] });
        const s = socket();
        const c = counted();
        reviewWhileOpen(s, c.token);
        s.readyState = 2;
        t.mock.timers.tick(3 * TOKEN_REVIEW_MS);
        assert.equal(c.reviews(), 0);
    });
});

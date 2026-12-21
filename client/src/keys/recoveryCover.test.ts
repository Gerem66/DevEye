import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createRecoveryCover, RecoveryCodePendingError, type RecoveryCover } from './recoveryCover';
import type { Keyring } from './ring';

const ring = (uncovered: boolean): Keyring => ({
    userId: 1,
    current: 1,
    keys: new Map(),
    held: false,
    uncovered,
    identity: null,
    identityUnreadable: false,
    lost: new Set(),
    retiring: [],
    draining: false
});

interface Bench {
    cover: RecoveryCover;
    /** Ce que l'onglet tient ; `null` : il ne garde rien (« à chaque action »). */
    held: Keyring | null;
    /** La fenêtre du code : ouverte ou en préparation, et ce que le compte en fait. */
    window: 'posed' | 'left' | 'none';
    /** Ce que la saisie du mot de passe ouvre comme fenêtre ; `null` : l'invite est refermée. */
    afterAsk: 'posed' | 'left' | 'none' | null;
    asks: number;
    rereads: number;
    shown: boolean;
    closed: number;
}

function bench(held: Keyring | null): Bench {
    const state: Bench = {
        held,
        window: 'none',
        afterAsk: 'posed',
        asks: 0,
        rereads: 0,
        shown: false,
        closed: 0,
        cover: createRecoveryCover({
            held: () => state.held,
            reread: async () => {
                state.rereads += 1;
                return state.held;
            },
            lags: async (_instanceId, keys) => keys.uncovered,
            outcome: async () => {
                const outcome = state.window;
                state.window = 'none';
                // Le code posé, le serveur a une copie de chaque clé : la relecture le voit.
                if (outcome === 'posed' && state.held) state.held = ring(false);
                return outcome;
            },
            reask: async () => {
                state.asks += 1;
                if (state.afterAsk === null) throw Object.assign(new Error('cancelled'), { code: 'locked' });
                state.window = state.afterAsk;
                return state.held ?? ring(true);
            },
            renewalShown: () => state.shown,
            closeRenewal: () => {
                state.closed += 1;
                state.shown = false;
            }
        })
    };
    return state;
}

describe('le code de récupération à noter avant de sceller', () => {
    it('rend sans rien demander les clés qu’un autre onglet a couvertes entre-temps', async () => {
        const b = bench(ring(false));
        const covered = await b.cover.cover(null, ring(true));
        assert.equal(covered.uncovered, false);
        assert.equal(b.asks, 0);
    });

    it('attend la fenêtre déjà ouverte, et rend les clés relues une fois le code noté', async () => {
        const b = bench(ring(true));
        b.window = 'posed';
        const covered = await b.cover.cover(null, ring(true));
        assert.equal(covered.uncovered, false);
        assert.deepEqual([b.asks, b.rereads], [0, 2]);
    });

    it('redemande le mot de passe quand aucune fenêtre n’est ouverte : sa preuve tire le code', async () => {
        const b = bench(ring(true));
        const covered = await b.cover.cover(null, ring(true));
        assert.equal(covered.uncovered, false);
        assert.equal(b.asks, 1);
    });

    it('ne rend rien à qui écarte la fenêtre, referme l’invite, ou dont le code n’a pas pu être préparé', async () => {
        const left = bench(ring(true));
        left.window = 'left';
        await assert.rejects(left.cover.cover(null, ring(true)), RecoveryCodePendingError);
        assert.equal(left.asks, 0);

        const cancelled = bench(ring(true));
        cancelled.afterAsk = null;
        await assert.rejects(
            cancelled.cover.cover(null, ring(true)),
            (e: unknown) => (e as { code?: unknown }).code === 'locked'
        );

        const unprepared = bench(ring(true));
        unprepared.afterAsk = 'none';
        await assert.rejects(unprepared.cover.cover(null, ring(true)), RecoveryCodePendingError);
        assert.equal(unprepared.asks, 1);
    });

    it('rend les clés de la saisie au compte qui ne garde rien, une fois son code noté', async () => {
        const b = bench(null);
        b.window = 'posed';
        const asked = ring(true);
        const covered = await b.cover.cover(null, asked);
        assert.deepEqual([covered.uncovered, covered.current, b.asks], [false, asked.current, 0]);

        const left = bench(null);
        left.window = 'left';
        await assert.rejects(left.cover.cover(null, ring(true)), RecoveryCodePendingError);
    });

    it('ne propose qu’une fenêtre à plusieurs demandes simultanées', async () => {
        const b = bench(ring(true));
        const [one, two] = await Promise.all([b.cover.cover(null, ring(true)), b.cover.cover(null, ring(true))]);
        assert.equal(one, two);
        assert.equal(b.asks, 1);
        // La passe finie, une demande suivante repart de l'état du moment.
        await b.cover.cover(null, ring(true));
        assert.equal(b.asks, 1);
    });

    it('écarte la fenêtre que personne n’a demandée quand un code a été posé ailleurs, et elle seule', async () => {
        const b = bench(ring(true));
        b.shown = true;
        await b.cover.catchUp(null);
        assert.equal(b.closed, 0);

        b.held = ring(false);
        await b.cover.catchUp(null);
        assert.equal(b.closed, 1);

        // Ni fenêtre de ce genre à l'écran, ni clé crue sans copie : rien à relire.
        const before = b.rereads;
        await b.cover.catchUp(null);
        assert.deepEqual([b.closed, b.rereads], [1, before]);

        // Un compte qui ne garde rien n'a pas de quoi savoir : sa fenêtre reste.
        const each = bench(null);
        each.shown = true;
        await each.cover.catchUp(null);
        assert.equal(each.closed, 0);
    });

    it('relit, de retour sur l’onglet, les clés qu’il croit sans copie', async () => {
        const b = bench(ring(true));
        await b.cover.catchUp(null);
        assert.deepEqual([b.rereads, b.closed, b.asks], [1, 0, 0]);
    });
});

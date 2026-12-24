import assert from 'node:assert/strict';
import { describe, it, type TestContext } from 'node:test';

import type { WebSocket } from '@fastify/websocket';
import { LIVE_CURSORS_EVENT, LIVE_PEERS_EVENT, LIVE_SAYS_EVENT, type LiveCursor } from '@deveye/types';

import { LiveHub, type CursorPass } from './hub';

const AT: LiveCursor = { x: 120, y: -40, kind: 'default' };
/** Ce que le serveur voit d'une position ou d'une bulle scellée : un bloc qu'il n'ouvre pas. */
const SEALED = { sealed: 'I1.c2NlbGzDqQ' };
const BOARD = ['view:whiteboard', 'l1:7'];
const CHANNEL = 'whiteboard:7';

function socket() {
    const frames: { command: string; data: Record<string, unknown> }[] = [];
    const fake = {
        bufferedAmount: 0,
        on: () => undefined,
        send: (raw: string) => {
            const msg = JSON.parse(raw) as { command: string; payload: { data: Record<string, unknown> } };
            frames.push({ command: msg.command, data: msg.payload.data });
        },
        close: () => undefined,
        ping: () => undefined,
        terminate: () => undefined
    };
    return {
        ws: fake as unknown as WebSocket,
        frames,
        clog: () => {
            fake.bufferedAmount = 1024 * 1024;
        }
    };
}

function harness(t: TestContext) {
    // Loin de zéro : le plancher de cadence compte depuis la dernière trame, `0` au départ.
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
    const hub = new LiveHub();
    const join = (userId: number, workspaceId: number) => {
        const s = socket();
        const live = hub.register(s.ws, userId, `session-${userId}`);
        live.here(workspaceId, BOARD, 'blue');
        return { ...s, live };
    };
    const pass = (workspaceId: number, name: string, sealed = false): CursorPass => ({
        channel: CHANNEL,
        feature: 'whiteboard',
        workspaceId,
        name,
        sealed
    });
    const tick = () => t.mock.timers.tick(100);
    const cursorsOf = (frames: { command: string; data: Record<string, unknown> }[]) =>
        frames.filter((f) => f.command === LIVE_CURSORS_EVENT).at(-1)?.data;
    const saysOf = (frames: { command: string; data: Record<string, unknown> }[]) =>
        frames.filter((f) => f.command === LIVE_SAYS_EVENT).at(-1)?.data.says;
    return { hub, join, pass, tick, cursorsOf, saysOf };
}

describe('LiveHub : curseurs dans un canal', () => {
    it('relie deux espaces entrés dans le même canal, et eux seuls', (t) => {
        const h = harness(t);
        const alice = h.join(1, 10);
        const bob = h.join(2, 20);
        const carol = h.join(3, 10);
        const aliceConn = alice.live.grantCursors(h.pass(10, 'alice'), 'red');
        bob.live.grantCursors(h.pass(20, 'bob'), 'green');
        h.tick();

        h.hub.cursor(alice.ws, { cursor: AT, channel: CHANNEL });
        h.hub.cursor(bob.ws, { cursor: null, channel: CHANNEL });
        h.hub.cursor(carol.ws, { cursor: AT, channel: null });
        h.tick();

        assert.deepEqual(h.cursorsOf(bob.frames), {
            workspaceId: 20,
            channel: CHANNEL,
            cursors: [{ connId: aliceConn, userId: 1, color: 'blue', name: 'alice', cursor: AT }]
        });
        // Carol est au même chemin que Alice, mais pas sur sa surface.
        assert.equal(h.cursorsOf(carol.frames), undefined);
        const peers = alice.frames.filter((f) => f.command === LIVE_PEERS_EVENT).at(-1)?.data.peers as {
            userId: number;
            cursor: LiveCursor | null;
        }[];
        assert.equal(peers.find((p) => p.userId === 1)?.cursor, null);
    });

    it('ignore une trame qui nomme un canal sans laissez-passer', (t) => {
        const h = harness(t);
        const alice = h.join(1, 10);
        const mallory = h.join(4, 10);
        alice.live.grantCursors(h.pass(10, 'alice'), 'red');
        h.hub.cursor(alice.ws, { cursor: null, channel: CHANNEL });
        h.tick();

        h.hub.cursor(mallory.ws, { cursor: AT, channel: CHANNEL });
        h.tick();

        assert.equal(h.cursorsOf(alice.frames), undefined);
    });

    it('rend la popup au curseur qui quitte son canal', (t) => {
        const h = harness(t);
        const alice = h.join(1, 10);
        const bob = h.join(2, 20);
        alice.live.grantCursors(h.pass(10, 'alice'), 'red');
        bob.live.grantCursors(h.pass(20, 'bob'), 'green');
        h.hub.cursor(alice.ws, { cursor: AT, channel: CHANNEL });
        h.hub.cursor(bob.ws, { cursor: null, channel: CHANNEL });
        h.tick();
        assert.equal((h.cursorsOf(bob.frames)?.cursors as unknown[]).length, 1);

        alice.live.revokeCursors(CHANNEL);
        h.tick();
        assert.deepEqual(h.cursorsOf(bob.frames)?.cursors, []);
        // Plus de laissez-passer : son curseur n'y rentre plus.
        h.hub.cursor(alice.ws, { cursor: AT, channel: CHANNEL });
        h.tick();
        assert.deepEqual(h.cursorsOf(bob.frames)?.cursors, []);
    });

    it('montre aux pairs du canal le pseudo changé, sans attendre un mouvement', (t) => {
        const h = harness(t);
        const alice = h.join(1, 10);
        const bob = h.join(2, 20);
        alice.live.grantCursors(h.pass(10, 'alice'), 'red');
        bob.live.grantCursors(h.pass(20, 'bob'), 'green');
        h.hub.cursor(alice.ws, { cursor: AT, channel: CHANNEL });
        h.hub.cursor(bob.ws, { cursor: null, channel: CHANNEL });
        h.tick();

        alice.live.nameChanged('alicia');
        h.tick();

        assert.deepEqual(
            (h.cursorsOf(bob.frames)?.cursors as { name: string }[]).map((c) => c.name),
            ['alicia']
        );
    });

    it('retire le canal à qui quitte l’espace qui l’a ouvert', (t) => {
        const h = harness(t);
        const alice = h.join(1, 10);
        const bob = h.join(2, 20);
        alice.live.grantCursors(h.pass(10, 'alice'), 'red');
        bob.live.grantCursors(h.pass(20, 'bob'), 'green');
        h.hub.cursor(alice.ws, { cursor: null, channel: CHANNEL });
        h.tick();

        bob.live.here(30, [], 'green');
        h.hub.cursor(bob.ws, { cursor: AT, channel: CHANNEL });
        h.tick();

        assert.equal(h.cursorsOf(alice.frames), undefined);
    });
});

describe('LiveHub : canal scellé', () => {
    it('n’y relaie que des positions scellées, sans les montrer à la salle', (t) => {
        const h = harness(t);
        const alice = h.join(1, 10);
        const bob = h.join(2, 10);
        const aliceConn = alice.live.grantCursors(h.pass(10, 'alice', true), 'red');
        bob.live.grantCursors(h.pass(10, 'bob', true), 'green');
        h.hub.cursor(bob.ws, { cursor: null, channel: CHANNEL });
        h.tick();

        h.hub.cursor(alice.ws, { cursor: AT, channel: CHANNEL });
        h.tick();
        assert.equal(h.cursorsOf(bob.frames), undefined);

        h.hub.cursor(alice.ws, { cursor: SEALED, channel: CHANNEL });
        h.tick();
        assert.deepEqual(h.cursorsOf(bob.frames)?.cursors, [
            { connId: aliceConn, userId: 1, color: 'blue', name: 'alice', cursor: SEALED }
        ]);
        const rosters = [...alice.frames, ...bob.frames].filter((f) => f.command === LIVE_PEERS_EVENT);
        assert.ok(rosters.length > 0);
        assert.ok(!JSON.stringify(rosters).includes(SEALED.sealed));

        // Le pointeur qui quitte la surface se dit toujours.
        h.hub.cursor(alice.ws, { cursor: null, channel: CHANNEL });
        h.tick();
        assert.deepEqual(h.cursorsOf(bob.frames)?.cursors, []);
    });

    it('ignore une position scellée hors d’un canal scellé', (t) => {
        const h = harness(t);
        const alice = h.join(1, 10);
        const bob = h.join(2, 10);
        const carol = h.join(3, 10);
        const dave = h.join(4, 10);
        alice.live.grantCursors(h.pass(10, 'alice'), 'red');
        bob.live.grantCursors(h.pass(10, 'bob'), 'green');
        h.hub.cursor(bob.ws, { cursor: null, channel: CHANNEL });
        h.tick();

        h.hub.cursor(alice.ws, { cursor: SEALED, channel: CHANNEL });
        h.hub.cursor(carol.ws, { cursor: SEALED, channel: null });
        h.tick();

        assert.equal(h.cursorsOf(bob.frames), undefined);
        assert.equal(h.cursorsOf(dave.frames), undefined);
    });

    it('applique la même règle à la bulle', (t) => {
        const h = harness(t);
        const alice = h.join(1, 10);
        const bob = h.join(2, 10);
        const carol = h.join(3, 10);
        const dave = h.join(4, 10);
        const aliceConn = alice.live.grantCursors(h.pass(10, 'alice', true), 'red');
        bob.live.grantCursors(h.pass(10, 'bob', true), 'green');
        h.hub.cursor(alice.ws, { cursor: null, channel: CHANNEL });
        h.hub.cursor(bob.ws, { cursor: null, channel: CHANNEL });
        h.tick();

        h.hub.say(alice.ws, 'en clair');
        h.tick();
        assert.equal(h.saysOf(bob.frames), undefined);

        h.hub.say(alice.ws, SEALED);
        h.tick();
        assert.deepEqual(h.saysOf(bob.frames), [{ connId: aliceConn, userId: 1, text: SEALED }]);

        // Sur la popup, les pairs du même chemin n'ont pas de quoi ouvrir un bloc scellé.
        h.hub.say(carol.ws, SEALED);
        h.tick();
        assert.equal(h.saysOf(dave.frames), undefined);
        h.hub.say(carol.ws, 'bonjour');
        h.tick();
        assert.deepEqual(
            (h.saysOf(dave.frames) as { text: unknown }[]).map((say) => say.text),
            ['bonjour']
        );
    });
});

describe('LiveHub : trames d’un compte', () => {
    const names = (frames: { command: string }[]) => frames.map((f) => f.command);

    it('atteint toutes les sockets du compte, ou toutes sauf une', () => {
        const hub = new LiveHub();
        const [tab, phone, stranger] = [socket(), socket(), socket()];
        hub.register(tab.ws, 1, 'session-a');
        hub.register(phone.ws, 1, 'session-b');
        hub.register(stranger.ws, 2, 'session-c');

        hub.toUser(1, 'task.update', { id: 'x' });
        hub.toUser(1, 'task.removed', { ids: ['x'] }, { except: tab.ws });

        assert.deepEqual(names(tab.frames), ['task.update']);
        assert.deepEqual(names(phone.frames), ['task.update', 'task.removed']);
        assert.deepEqual(names(stranger.frames), []);
    });

    it('ne retient pas derrière la contre-pression une trame qui clôt un état', () => {
        const hub = new LiveHub();
        const slow = socket();
        hub.register(slow.ws, 1, 'session-a');
        slow.clog();

        hub.toUser(1, 'task.update', { state: 'running' });
        hub.toUser(1, 'task.update', { state: 'done' }, { must: true });

        assert.deepEqual(
            slow.frames.map((f) => f.data.state),
            ['done']
        );
    });

    it('signale les sessions qu’une révocation ferme', () => {
        const hub = new LiveHub();
        const gone: unknown[] = [];
        hub.onSessionsRevoked((sessions) => gone.push(sessions));

        hub.closeSession('session-a');
        hub.closeSessionsOf(1, 'session-b');

        assert.deepEqual(gone, [{ sessionId: 'session-a' }, { userId: 1, keepSessionId: 'session-b' }]);
    });
});

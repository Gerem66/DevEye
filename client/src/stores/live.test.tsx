import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { LIVE_CURSORS_EVENT, type LiveCursor } from '@deveye/types';

import { useLiveCursorSurface, type LiveCursorCodec, type LiveCursorSurface } from '@/live/cursorSurface';
import { sealCursor } from '@/live/sealedFrames';
import { ViewScope } from '@/telemetry/ViewScope';
import { fakeServer } from '@/test/fakeServer';
import { onLiveCursors, resetLiveCursors, useLive } from './live';

/**
 * Les curseurs d'un canal scellé arrivent en blocs que le serveur n'a pas lus :
 * le magasin les rouvre par le codec de la surface déclarée sur ce canal, et ne
 * montre que ce qui s'ouvre.
 */

const server = fakeServer();
const CHANNEL = 'whiteboard:7';

/** Un sceau de papier, lié à qui scelle ; « lent » dans le clair fait traîner son ouverture. */
const paper = (connId: string): LiveCursorCodec => ({
    seal: async (plain) => `papier:${connId}:${plain}`,
    open: async (sealed, from) => {
        const prefix = `papier:${from}:`;
        if (!sealed.startsWith(prefix)) return null;
        if (sealed.includes('-777')) await new Promise((resolve) => setTimeout(resolve, 40));
        return sealed.slice(prefix.length);
    }
});

const surface: LiveCursorSurface = {
    channel: CHANNEL,
    codec: paper('moi'),
    fromScreen: (x, y) => ({ x, y }),
    toScreen: (x, y) => ({ x, y }),
    subscribe: () => () => undefined
};

function Board({ on }: { on: LiveCursorSurface | null }) {
    useLiveCursorSurface(on);
    return null;
}

function Seen() {
    const { cursors, cursorChannel } = useLive();
    return (
        <output data-testid='seen'>
            {JSON.stringify({ channel: cursorChannel, at: cursors.map((c) => [c.connId, c.cursor.x, c.cursor.y]) })}
        </output>
    );
}

const seen = (): unknown => JSON.parse(screen.getByTestId('seen').textContent);

async function mount(on: LiveCursorSurface | null): Promise<void> {
    render(
        <>
            <ViewScope id='whiteboard'>
                <Board on={on} />
            </ViewScope>
            <Seen />
        </>
    );
    await server.connect();
    server.workspace('personal');
}

const peer = (connId: string, cursor: LiveCursor | { sealed: string }) => ({
    connId,
    userId: 2,
    color: 'blue',
    name: 'alice',
    cursor
});
const push = (cursors: unknown[]): void =>
    server.push(LIVE_CURSORS_EVENT, { workspaceId: 1, channel: CHANNEL, cursors });
const at = (x: number): LiveCursor => ({ x, y: 5, kind: 'default' });

afterEach(() => {
    cleanup();
    resetLiveCursors(null);
});

test('rouvre les curseurs scellés par le codec de la surface, et écarte ceux qui ne s’ouvrent pas', async () => {
    await mount(surface);
    const heard: unknown[] = [];
    const stop = onLiveCursors(CHANNEL, (cursors) => heard.push(cursors.map((c) => [c.connId, c.cursor.x])));

    push([
        peer('conn-a', { sealed: await sealCursor(paper('conn-a'), at(12)) }),
        // Scellé par une autre connexion que celle que le serveur annonce.
        peer('conn-b', { sealed: await sealCursor(paper('conn-a'), at(99)) }),
        peer('conn-c', { sealed: 'du bruit' })
    ]);

    await waitFor(() => assert.deepEqual(seen(), { channel: CHANNEL, at: [['conn-a', 12, 5]] }));
    assert.deepEqual(heard, [[['conn-a', 12]]]);
    stop();
});

test('ne laisse pas une ouverture lente recouvrir une trame plus récente', async () => {
    await mount(surface);
    push([peer('conn-a', { sealed: await sealCursor(paper('conn-a'), at(-777)) })]);
    push([peer('conn-a', { sealed: await sealCursor(paper('conn-a'), at(2)) })]);

    await waitFor(() => assert.deepEqual(seen(), { channel: CHANNEL, at: [['conn-a', 2, 5]] }));
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.deepEqual(seen(), { channel: CHANNEL, at: [['conn-a', 2, 5]] });
});

test('oublie une ouverture en cours quand le curseur change de surface', async () => {
    await mount(surface);
    push([peer('conn-a', { sealed: await sealCursor(paper('conn-a'), at(-777)) })]);
    await new Promise((resolve) => setTimeout(resolve, 10));
    act(() => resetLiveCursors(null));
    await new Promise((resolve) => setTimeout(resolve, 80));

    assert.deepEqual(seen(), { channel: null, at: [] });
});

test('ne montre rien de scellé sans surface pour l’ouvrir, et laisse le clair tel quel', async () => {
    await mount(null);
    push([peer('conn-a', { sealed: await sealCursor(paper('conn-a'), at(12)) }), peer('conn-b', at(3))]);
    await waitFor(() => assert.deepEqual(seen(), { channel: CHANNEL, at: [['conn-b', 3, 5]] }));

    push([peer('conn-b', at(4))]);
    await waitFor(() => assert.deepEqual(seen(), { channel: CHANNEL, at: [['conn-b', 4, 5]] }));
});

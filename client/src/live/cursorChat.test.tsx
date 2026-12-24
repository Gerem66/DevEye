import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { LIVE_SAY_COMMAND, LIVE_SAYS_EVENT } from '@deveye/types';

import { fakeServer } from '@/test/fakeServer';
import { closeCursorChat, openCursorChat, setCursorChatText, setSayCodec, useSays } from './cursorChat';
import { openSay, sealSay, type LiveCursorCodec } from './sealedFrames';

/**
 * Sur une surface à codec, la bulle suit les curseurs : ce qu'on tape part
 * scellé, et ce que disent les pairs se rouvre ou ne se montre pas.
 */

const server = fakeServer();

const paper = (connId: string): LiveCursorCodec => ({
    seal: async (plain) => `papier:${connId}:${plain}`,
    open: async (sealed, from) => (sealed.startsWith(`papier:${from}:`) ? sealed.slice(`papier:${from}:`.length) : null)
});

function Heard() {
    return <output data-testid='says'>{JSON.stringify(useSays())}</output>;
}

const heard = (): unknown => JSON.parse(screen.getByTestId('says').textContent);
const posted = (): { message: unknown }[] =>
    (server.calls as (command: string) => { message: unknown }[])(LIVE_SAY_COMMAND);
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 220));

afterEach(() => {
    closeCursorChat();
    setSayCodec(null);
    cleanup();
});

test('poste le texte scellé sous un codec, jamais en clair, et le retrait après lui', async () => {
    await server.connect();
    const mine = paper('moi');
    setSayCodec(mine);

    openCursorChat();
    setCursorChatText('rendez-vous à midi');
    await settle();
    closeCursorChat();
    await settle();

    const frames = posted();
    assert.equal(frames.length, 2);
    const first = frames[0].message as { sealed: string };
    assert.equal(await openSay(mine, first.sealed, 'moi'), 'rendez-vous à midi');
    assert.equal(frames[1].message, null);
    assert.ok(frames.every((frame) => typeof frame.message !== 'string'));
});

test('poste le texte tel quel hors d’une surface à codec', async () => {
    await server.connect();
    openCursorChat();
    setCursorChatText('bonjour');
    await settle();

    assert.deepEqual(posted(), [{ message: 'bonjour' }]);
});

test('rouvre les bulles scellées des pairs, et ne montre pas ce qui ne s’ouvre pas', async () => {
    render(<Heard />);
    await server.connect();
    server.workspace('personal');
    setSayCodec(paper('moi'));

    server.push(LIVE_SAYS_EVENT, {
        workspaceId: 1,
        says: [
            { connId: 'conn-a', userId: 2, text: { sealed: await sealSay(paper('conn-a'), 'coucou') } },
            { connId: 'conn-b', userId: 3, text: { sealed: await sealSay(paper('conn-a'), 'usurpé') } },
            { connId: 'conn-c', userId: 4, text: 'en clair' }
        ]
    });
    await waitFor(() =>
        assert.deepEqual(heard(), [
            { connId: 'conn-a', text: 'coucou' },
            { connId: 'conn-c', text: 'en clair' }
        ])
    );

    // Sans codec, un bloc scellé n'a rien pour s'ouvrir.
    setSayCodec(null);
    server.push(LIVE_SAYS_EVENT, {
        workspaceId: 1,
        says: [{ connId: 'conn-a', userId: 2, text: { sealed: await sealSay(paper('conn-a'), 'coucou') } }]
    });
    await waitFor(() => assert.deepEqual(heard(), []));
});

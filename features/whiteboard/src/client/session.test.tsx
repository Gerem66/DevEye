import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newItemKey, webCryptoProvider } from '@deveye/types/crypto';
import { waitFor } from '@testing-library/react';
import { fakeServer, paperCell, Refusal } from 'deveye-sdk-client/testing';

import {
    BOARD_KEY_CELL,
    sealedElementSchema,
    WHITEBOARD_ELEMENTS_EVENT,
    type BoardFile,
    type SceneElement
} from '../contracts/domain';
import { sealedBoardCodec, type SealedBoardCodec } from '../contracts/sealedBoard';
import { manifest } from '../manifest';
import { api } from './api';
import { BoardSession, type SceneBridge } from './session';

/**
 * La séance d'un tableau chiffré de bout en bout : l'éditeur n'y voit que du
 * clair, le serveur que des enveloppes. Ce qui arrive est ouvert par la clé du
 * tableau avant d'être dessiné, ce qui part est scellé par elle.
 */

const server = fakeServer();
const boards = server.feature(manifest);

const BOARD = 7;
const BOARD_OTHER = '99999999-9999-4999-8999-999999999999';
const SECRET = 'Texte que le serveur ne lit pas';
const PNG =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

const text = (id: string, over: Partial<SceneElement> = {}): SceneElement => ({
    id,
    type: 'text',
    version: 1,
    versionNonce: 10,
    isDeleted: false,
    index: 'a0',
    updated: 1_700_000_000_000,
    text: SECRET,
    ...over
});

/** Le tableau tel que le serveur le garde : la cellule de sa clé, et de quoi sceller comme un autre onglet. */
async function sealedBoard(holder = 'whiteboard'): Promise<{ key: string; codec: SealedBoardCodec }> {
    const tier = { seal: async (plain: string, label: string) => paperCell(holder, label, plain) };
    const { cell, cipher } = await newItemKey(webCryptoProvider(), tier, BOARD_KEY_CELL);
    return { key: cell, codec: sealedBoardCodec(cipher, () => 'alias-autre-onglet') };
}

/** L'éditeur, réduit à ce que la séance lui demande. */
function editor(): SceneBridge & { scene: Map<string, SceneElement>; files: Map<string, BoardFile> } {
    const scene = new Map<string, SceneElement>();
    const files = new Map<string, BoardFile>();
    return {
        scene,
        files,
        elements: () => [...scene.values()],
        merge: (remote) => remote.forEach((el) => scene.set(el.id, el)),
        peers: () => undefined,
        file: (id) => files.get(id) ?? null,
        addFiles: (added) => added.forEach((file) => files.set(file.id, file))
    };
}

async function open(joined: {
    elements: SceneElement[];
    sealed: { key: string; title: string } | null;
    fileIds?: string[];
    /** La place que le serveur donne à cette connexion dans le canal des curseurs. */
    seat?: { channel: string; connId: string | null };
}) {
    boards.on('whiteboard.join', ({ clientId }) => ({
        seq: 3,
        elements: joined.elements,
        peers: joined.seat
            ? [
                  {
                      clientId,
                      connId: joined.seat.connId,
                      userId: 1,
                      name: 'Camille',
                      color: 'blue' as const,
                      canWrite: true
                  }
              ]
            : [],
        overQuota: false,
        channel: joined.seat?.channel ?? null,
        title: '',
        sealed: joined.sealed,
        fileIds: joined.fileIds ?? [],
        canWrite: true,
        appearance: { background: null, theme: null }
    }));
    boards.on('whiteboard.leave', () => ({}));
    server.workspace('personal');
    await server.connect();
    const session = new BoardSession(BOARD);
    session.start();
    return session;
}

test('entre dans un tableau chiffré : l’éditeur reçoit les éléments et le titre en clair', async () => {
    const { key, codec } = await sealedBoard();
    const session = await open({
        elements: [await codec.sealElement(text('a'))],
        sealed: { key, title: await codec.sealTitle('Plan de table') }
    });
    await waitFor(() => assert.equal(session.snapshot().status, 'synced'));
    const view = session.snapshot();
    assert.equal(view.sealed, true);
    assert.equal(view.title, 'Plan de table');
    assert.deepEqual(view.initial?.elements, [text('a')]);
    assert.equal(view.unreadable, 0);
    session.stop();
});

test('les curseurs d’un tableau chiffré se scellent sous sa clé, au nom de la connexion assise', async () => {
    const { key, codec } = await sealedBoard();
    const session = await open({
        elements: [],
        sealed: { key, title: await codec.sealTitle('') },
        seat: { channel: 'whiteboard:7', connId: 'conn-moi' }
    });
    await waitFor(() => assert.equal(session.snapshot().status, 'synced'));
    const view = session.snapshot();
    assert.equal(view.channel, 'whiteboard:7');
    const mine = view.cursorCodec;
    assert.ok(mine);
    const frame = '{"x":1,"y":2,"kind":"default"}';
    const sealed = await mine.seal(frame);
    assert.equal(sealed.includes('"'), false);
    // Un autre onglet qui a la clé la lit, et ne la prend pas pour celle d'une autre connexion.
    assert.equal(await codec.openLive(sealed, 'conn-moi'), frame);
    assert.equal(await codec.openLive(sealed, 'conn-autre'), null);
    assert.equal(await mine.open(await codec.sealLive(frame, 'conn-autre'), 'conn-autre'), frame);
    session.stop();
});

test('un tableau chiffré sans connexion assise n’a pas de canal, un tableau ordinaire garde le sien en clair', async () => {
    const { key, codec } = await sealedBoard();
    const sealedOne = await open({
        elements: [],
        sealed: { key, title: await codec.sealTitle('') },
        seat: { channel: 'whiteboard:7', connId: null }
    });
    await waitFor(() => assert.equal(sealedOne.snapshot().status, 'synced'));
    assert.deepEqual([sealedOne.snapshot().channel, sealedOne.snapshot().cursorCodec], [null, null]);
    sealedOne.stop();

    const ordinary = await open({ elements: [], sealed: null, seat: { channel: 'whiteboard:7', connId: 'conn-moi' } });
    await waitFor(() => assert.equal(ordinary.snapshot().status, 'synced'));
    assert.deepEqual([ordinary.snapshot().channel, ordinary.snapshot().cursorCodec], ['whiteboard:7', null]);
    ordinary.stop();
});

test('ce qui est dessiné part scellé, et ce qu’un autre onglet envoie se dessine en clair', async () => {
    const { key, codec } = await sealedBoard();
    const session = await open({ elements: [], sealed: { key, title: await codec.sealTitle('') } });
    await waitFor(() => assert.equal(session.snapshot().status, 'synced'));
    const bridge = editor();
    session.bind(bridge);

    const pushed: SceneElement[] = [];
    boards.on('whiteboard.push', (input) => {
        pushed.push(...input.elements);
        return { seq: 4, accepted: input.elements.length, refused: null };
    });
    bridge.scene.set('mine', text('mine'));
    session.changed();
    await waitFor(() => assert.equal(pushed.length, 1));
    assert.equal(sealedElementSchema.safeParse(pushed[0]).success, true);
    assert.equal(JSON.stringify(pushed).includes(SECRET), false);
    assert.deepEqual(await codec.openElement(pushed[0]!), text('mine'));

    server.push(WHITEBOARD_ELEMENTS_EVENT, {
        boardId: BOARD,
        seq: 4,
        from: BOARD_OTHER,
        elements: [await codec.sealElement(text('theirs', { text: 'Venu d’un autre onglet' }))]
    });
    await waitFor(() => assert.equal(bridge.scene.get('theirs')?.text, 'Venu d’un autre onglet'));
    session.stop();
});

test('une enveloppe falsifiée n’est pas dessinée, et l’écran sait combien manquent', async () => {
    const { key, codec } = await sealedBoard();
    const forged = { ...(await codec.sealElement(text('b'))), version: 9 };
    const session = await open({
        elements: [await codec.sealElement(text('a')), forged],
        sealed: { key, title: await codec.sealTitle('') }
    });
    await waitFor(() => assert.equal(session.snapshot().status, 'synced'));
    assert.deepEqual(
        session.snapshot().initial?.elements.map((el) => el.id),
        ['a']
    );
    assert.equal(session.snapshot().unreadable, 1);
    session.stop();
});

test('une image part scellée sous un pseudonyme, et revient en clair sous son identifiant', async () => {
    const { key, codec } = await sealedBoard();
    const fileId = 'f'.repeat(40);
    const theirs = 'e'.repeat(40);
    const image = await codec.sealFile({ id: theirs, mimeType: 'image/png', dataURL: PNG });
    assert.ok(image !== null);
    const session = await open({
        elements: [await codec.sealElement(text('img-theirs', { type: 'image', fileId: theirs }))],
        sealed: { key, title: await codec.sealTitle('') },
        fileIds: [image.fileId]
    });
    await waitFor(() => assert.equal(session.snapshot().status, 'synced'));
    boards.on('whiteboard.files', (input) => ({
        files: [],
        sealed: input.fileIds.includes(image.fileId) ? [{ id: image.fileId, data: image.sealed, created: 1 }] : [],
        missing: [],
        more: []
    }));
    boards.on('whiteboard.push', (input) => ({ seq: 4, accepted: input.elements.length, refused: null }));
    const added: { fileId: string; sealed?: string; dataURL?: string }[] = [];
    boards.on('whiteboard.fileAdd', (input) => {
        added.push(input);
        return { fileId: input.fileId, created: true };
    });

    // Comme Excalidraw, l'éditeur se relie avant d'avoir chargé la scène de l'entrée.
    const bridge = editor();
    session.bind(bridge);
    bridge.merge(session.snapshot().initial?.elements ?? []);
    await waitFor(() => assert.equal(bridge.files.get(theirs)?.dataURL, PNG));

    bridge.files.set(fileId, { id: fileId, mimeType: 'image/png', dataURL: PNG, created: 2 });
    bridge.scene.set('img-mine', text('img-mine', { type: 'image', fileId }));
    session.changed();
    await waitFor(() => assert.equal(added.length, 1));
    assert.notEqual(added[0]?.fileId, fileId);
    assert.match(added[0]?.fileId ?? '', /^[0-9a-f]{32}$/);
    assert.equal(added[0]?.dataURL, undefined);
    assert.equal(added[0]?.sealed?.includes('iVBOR'), false);
    session.stop();
});

test('l’aperçu pris en fermant le tableau part scellé, avant que le siège soit rendu', async () => {
    const { key, codec } = await sealedBoard();
    const session = await open({ elements: [], sealed: { key, title: await codec.sealTitle('') } });
    await waitFor(() => assert.equal(session.snapshot().status, 'synced'));
    const calls: string[] = [];
    let sent: { sealed?: string; dataURL?: string } = {};
    boards.on('whiteboard.setPreview', (input) => {
        calls.push('setPreview');
        sent = input;
        return { boardId: BOARD };
    });
    boards.on('whiteboard.leave', () => {
        calls.push('leave');
        return {};
    });

    // L'ordre du démontage : la séance s'arrête, puis l'éditeur rend son dernier aperçu.
    session.stop();
    const saved = await session.savePreview(new Promise((resolve) => setTimeout(() => resolve(PNG), 20)));

    assert.equal(saved, true);
    await waitFor(() => assert.deepEqual(calls, ['setPreview', 'leave']));
    assert.equal(sent.dataURL, undefined);
    assert.equal(await codec.openPreview(sent.sealed ?? ''), PNG);
    assert.equal(await session.savePreview(Promise.resolve(null)), false);
});

test('session verrouillée : rien ne part, et ce qui a été dessiné part au déverrouillage', async () => {
    const { key, codec } = await sealedBoard();
    const session = await open({ elements: [], sealed: { key, title: await codec.sealTitle('') } });
    await waitFor(() => assert.equal(session.snapshot().status, 'synced'));
    const bridge = editor();
    session.bind(bridge);
    const pushed: SceneElement[] = [];
    boards.on('whiteboard.push', (input) => {
        pushed.push(...input.elements);
        return { seq: 4, accepted: input.elements.length, refused: null };
    });

    session.lock();
    assert.equal(session.snapshot().status, 'locked');
    assert.equal(boards.calls('whiteboard.leave').length, 1);
    bridge.scene.set('late', text('late'));
    session.changed();
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(pushed.length, 0);
    assert.equal(session.pending(), true);

    await session.unlock();
    await waitFor(() => assert.equal(pushed.length, 1));
    assert.deepEqual(await codec.openElement(pushed[0]!), text('late'));
    assert.equal(boards.calls('whiteboard.join').length, 2);
    session.stop();
});

test('revenue d’une trame perdue sur une session verrouillée, la séance attend le geste de déverrouiller', async () => {
    const { key, codec } = await sealedBoard();
    const session = await open({ elements: [], sealed: { key, title: await codec.sealTitle('') } });
    await waitFor(() => assert.equal(session.snapshot().status, 'synced'));
    const answer = boards.calls('whiteboard.join').length;
    assert.equal(answer, 1);

    // Le serveur a oublié ce siège et la session s'est verrouillée : la séance ne demande rien d'elle-même.
    let locked = true;
    const seated = {
        seq: 20,
        elements: [],
        peers: [],
        overQuota: false,
        channel: null,
        title: '',
        sealed: { key, title: await codec.sealTitle('') },
        fileIds: [],
        canWrite: true,
        appearance: { background: null, theme: null }
    };
    boards.on('whiteboard.join', () => {
        if (locked) throw new Refusal('locked');
        return seated;
    });
    server.push(WHITEBOARD_ELEMENTS_EVENT, { boardId: BOARD, seq: 12, from: BOARD_OTHER, elements: [] });
    await waitFor(() => assert.equal(session.snapshot().status, 'locked'), { timeout: 5_000 });
    assert.equal(server.ciphers.asked, 1);

    locked = false;
    await session.unlock();
    await waitFor(() => assert.equal(session.snapshot().status, 'synced'));
    session.stop();
});

test('une clé que ce navigateur n’ouvre pas : le tableau est dit illisible, et le siège rendu', async () => {
    const { key, codec } = await sealedBoard('ailleurs');
    const session = await open({ elements: [], sealed: { key, title: await codec.sealTitle('Secret') } });
    await waitFor(() => assert.equal(session.snapshot().status, 'unreadable'));
    assert.equal(session.snapshot().initial, null);
    assert.equal(boards.calls('whiteboard.leave').length, 1);
    session.stop();
});

test('des clés prises avant l’invite et périmées depuis : celles que l’onglet tient après elle ouvrent le tableau', async () => {
    const { key, codec } = await sealedBoard();
    // Le compte a changé de mode sur un autre appareil : ce que l'onglet rend avant l'invite n'ouvre plus rien.
    const held = api.clientCipher;
    api.clientCipher = async (opts) => ({ ...(await held(opts)), open: () => Promise.reject(new Error('périmée')) });
    try {
        const seated = {
            seq: 3,
            elements: [await codec.sealElement(text('a'))],
            peers: [],
            overQuota: false,
            channel: null,
            title: '',
            sealed: { key, title: await codec.sealTitle('Plan') },
            fileIds: [],
            canWrite: true,
            appearance: { background: null, theme: null }
        };
        let refused = false;
        boards.on('whiteboard.join', () => {
            if (refused) return seated;
            refused = true;
            throw new Refusal('locked');
        });
        boards.on('whiteboard.leave', () => ({}));
        server.workspace('personal');
        await server.connect();
        const session = new BoardSession(BOARD);
        session.start();
        await waitFor(() => assert.equal(session.snapshot().status, 'synced'));
        assert.equal(session.snapshot().title, 'Plan');
        assert.equal(session.snapshot().initial?.elements[0]?.text, SECRET);
        session.stop();
    } finally {
        api.clientCipher = held;
    }
});

test('un tableau ordinaire s’ouvre et s’écrit en clair, comme avant', async () => {
    const session = await open({ elements: [text('a')], sealed: null });
    await waitFor(() => assert.equal(session.snapshot().status, 'synced'));
    assert.equal(session.snapshot().sealed, false);
    const bridge = editor();
    session.bind(bridge);
    const pushed: SceneElement[] = [];
    boards.on('whiteboard.push', (input) => {
        pushed.push(...input.elements);
        return { seq: 4, accepted: input.elements.length, refused: null };
    });
    bridge.scene.set('b', text('b'));
    session.changed();
    await waitFor(() => assert.deepEqual(pushed, [text('b')]));
    session.stop();
});

test('un texte encore vide ne part pas : il attend que quelque chose y soit écrit', async () => {
    const session = await open({ elements: [], sealed: null });
    await waitFor(() => assert.equal(session.snapshot().status, 'synced'));
    const bridge = editor();
    session.bind(bridge);
    const pushed: SceneElement[] = [];
    boards.on('whiteboard.push', (input) => {
        pushed.push(...input.elements);
        return { seq: 4, accepted: input.elements.length, refused: null };
    });

    // Reçu vide, un autre participant le restaurerait supprimé et renverrait cette suppression.
    bridge.scene.set('t', text('t', { version: 2, text: '' }));
    bridge.scene.set('r', text('r', { type: 'rectangle', text: undefined }));
    session.changed();
    await waitFor(() =>
        assert.deepEqual(
            pushed.map((el) => el.id),
            ['r']
        )
    );
    assert.equal(session.pending(), false);

    bridge.scene.set('t', text('t', { version: 3, text: 'Enfin écrit' }));
    session.changed();
    await waitFor(() =>
        assert.deepEqual(
            pushed.map((el) => [el.id, el.version]),
            [
                ['r', 1],
                ['t', 3]
            ]
        )
    );
    session.stop();
});

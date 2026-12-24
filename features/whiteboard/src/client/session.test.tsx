import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newItemKey, openItemKey, webCryptoProvider } from '@deveye/types/crypto';
import { waitFor } from '@testing-library/react';
import { fakeServer, paperCell, Refusal } from 'deveye-sdk-client/testing';

import {
    BOARD_KEY_CELL,
    sealedElementSchema,
    WHITEBOARD_ELEMENTS_EVENT,
    WHITEBOARD_REKEYED_EVENT,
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
    /** Sans rang, celui sous lequel l'onglet scelle ; sans `stale`, une clé qui vaut encore. */
    sealed: { key: string; title: string; kid?: number; stale?: boolean } | null;
    fileIds?: string[];
    canWrite?: boolean;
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
        sealed: joined.sealed === null ? null : { kid: 1, stale: false, ...joined.sealed },
        fileIds: joined.fileIds ?? [],
        canWrite: joined.canWrite ?? true,
        appearance: { background: null, theme: null }
    }));
    boards.on('whiteboard.leave', () => ({}));
    server.workspace('personal');
    await server.connect();
    const session = new BoardSession(BOARD);
    session.start();
    return session;
}

/** Ce que le serveur rend d'une entrée dans un tableau scellé sous `key`. */
const seated = (
    key: string,
    title: string,
    over: { kid?: number; stale?: boolean; elements?: SceneElement[]; seq?: number } = {}
) => ({
    seq: over.seq ?? 3,
    elements: over.elements ?? [],
    peers: [],
    overQuota: false,
    channel: null,
    title: '',
    sealed: { key, title, kid: over.kid ?? 1, stale: over.stale ?? false },
    fileIds: [],
    canWrite: true,
    appearance: { background: null, theme: null }
});

/** Le codec de la clé qu'une cellule range, ouverte comme un autre onglet de l'espace l'ouvrirait. */
async function codecOf(cell: string): Promise<SealedBoardCodec> {
    const tier = await api.peekClientCipher();
    assert.ok(tier !== null);
    return sealedBoardCodec(await openItemKey(webCryptoProvider(), tier, BOARD_KEY_CELL, cell), () => 'alias-relu');
}

const staleBoardKey = (): Refusal =>
    new Refusal('conflict', 'La clé de ce tableau a changé : il se recharge.', { staleBoardKey: true });

/** Ce que `whiteboard.rename` rend : la séance n'en lit rien. */
const RENAMED = {
    board: {
        id: BOARD,
        title: '',
        createdAt: 1,
        updatedAt: 1,
        updatedBy: 1,
        byteSize: 0,
        hasPreview: false,
        previewVersion: 0,
        foreign: false,
        theme: null,
        background: null,
        sealed: null
    }
};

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
    const kids: (number | undefined)[] = [];
    boards.on('whiteboard.push', (input) => {
        pushed.push(...input.elements);
        kids.push(input.kid);
        return { seq: 4, accepted: input.elements.length, refused: null };
    });
    bridge.scene.set('mine', text('mine'));
    session.changed();
    await waitFor(() => assert.equal(pushed.length, 1));
    // Le rang de la clé du tableau part avec ce qu'elle scelle.
    assert.deepEqual(kids, [1]);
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
    const added: { fileId: string; sealed?: string; dataURL?: string; kid?: number }[] = [];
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
    assert.equal(added[0]?.kid, 1);
    session.stop();
});

test('l’aperçu pris en fermant le tableau part scellé, avant que le siège soit rendu', async () => {
    const { key, codec } = await sealedBoard();
    const session = await open({ elements: [], sealed: { key, title: await codec.sealTitle('') } });
    await waitFor(() => assert.equal(session.snapshot().status, 'synced'));
    const calls: string[] = [];
    let sent: { sealed?: string; dataURL?: string; kid?: number } = {};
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
    assert.equal(sent.kid, 1);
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
    const again = seated(key, await codec.sealTitle(''), { seq: 20 });
    boards.on('whiteboard.join', () => {
        if (locked) throw new Refusal('locked');
        return again;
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
        const entered = seated(key, await codec.sealTitle('Plan'), {
            elements: [await codec.sealElement(text('a'))]
        });
        // La clé de l'espace a aussi pu être renouvelée par un autre membre : l'onglet relit les siennes.
        server.ciphers.renewedTo = 2;
        let refused = false;
        boards.on('whiteboard.join', () => {
            if (refused) return entered;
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
        assert.equal(server.ciphers.kid, 2);
        session.stop();
    } finally {
        api.clientCipher = held;
    }
});

test('des clés enfin à jour : un tableau dit illisible se rouvre', async () => {
    const elsewhere = await sealedBoard('ailleurs');
    const session = await open({ elements: [], sealed: { key: elsewhere.key, title: '' } });
    await waitFor(() => assert.equal(session.snapshot().status, 'unreadable'));

    const { key, codec } = await sealedBoard();
    boards.on('whiteboard.join', async () => seated(key, await codec.sealTitle('Rouvert')));
    session.keysChanged();
    await waitFor(() => assert.equal(session.snapshot().status, 'synced'));
    assert.equal(session.snapshot().title, 'Rouvert');
    session.stop();
});

/**
 * La clé de l'espace a changé depuis que celle du tableau a été tirée : le
 * serveur rend `stale`, et ne reçoit plus rien avant qu'un navigateur ait
 * rescellé le tableau sous une clé neuve.
 */
async function staleBoard(elements: SceneElement[] = [text('a')]) {
    const { key, codec } = await sealedBoard();
    const title = await codec.sealTitle('Plan de table');
    const stored = await Promise.all(elements.map((el) => codec.sealElement(el)));
    let now = seated(key, title, { stale: true, elements: stored });
    const calls: string[] = [];
    let posed: { key: string; title: string; elements: SceneElement[] } | null = null;
    boards.on('whiteboard.join', () => {
        calls.push('join');
        return now;
    });
    boards.on('whiteboard.leave', () => ({}));
    boards.on('whiteboard.rekey', (input) => {
        calls.push('rekey');
        posed = input;
        now = seated(input.key, input.title, { kid: 2, elements: input.elements, seq: 4 });
        return { kid: 2 };
    });
    const pushed: { elements: SceneElement[]; kid?: number }[] = [];
    boards.on('whiteboard.push', (input) => {
        pushed.push({ elements: input.elements, kid: input.kid });
        return { seq: 5, accepted: input.elements.length, refused: null };
    });
    return {
        key,
        title,
        stored,
        old: codec,
        calls,
        pushed,
        posed: () => posed,
        /** Un autre navigateur a posé cette clé neuve : ce que le serveur rend désormais. */
        rekeyedTo(next: { key: string; title: string; elements: SceneElement[] }) {
            now = seated(next.key, next.title, { kid: 2, elements: next.elements, seq: 4 });
        },
        async start() {
            server.workspace('personal');
            await server.connect();
            const session = new BoardSession(BOARD);
            session.start();
            return session;
        }
    };
}

test('une clé à renouveler : la séance en tire une neuve, et ce qui a été dessiné entre-temps part sous elle', async () => {
    const board = await staleBoard();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    boards.on('whiteboard.rekeyBegin', async () => {
        board.calls.push('begin');
        await held;
        return {
            state: 'open' as const,
            key: board.key,
            title: board.title,
            preview: null,
            elements: board.stored,
            fileIds: []
        };
    });
    const session = await board.start();
    await waitFor(() => assert.equal(session.snapshot().status, 'renewing'));
    // Le tableau se lit pendant ce temps.
    assert.equal(session.snapshot().initial?.elements[0]?.text, SECRET);

    const bridge = editor();
    session.bind(bridge);
    bridge.scene.set('late', text('late', { text: 'Dessiné pendant le renouvellement' }));
    session.changed();
    const renamed = session.rename('Nouveau nom');
    let titled: { sealedTitle?: string; kid?: number } = {};
    boards.on('whiteboard.rename', (input) => {
        titled = input;
        return RENAMED;
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.deepEqual([board.pushed.length, titled.kid, session.pending()], [0, undefined, true]);

    release();
    await renamed;
    await waitFor(() => assert.equal(board.pushed.length, 1));
    assert.notEqual(session.snapshot().status, 'renewing');
    assert.deepEqual(board.calls, ['join', 'begin', 'rekey', 'join']);

    // La clé posée n'est plus l'ancienne, et l'ancienne n'ouvre rien de ce qui s'écrit depuis.
    const posed = board.posed()!;
    assert.notEqual(posed.key, board.key);
    const next = await codecOf(posed.key);
    assert.equal((await next.openElement(posed.elements[0]!))?.text, SECRET);
    assert.equal(await board.old.openElement(posed.elements[0]!), null);
    assert.equal(await next.openTitle(posed.title), 'Plan de table');

    assert.equal(board.pushed[0]?.kid, 2);
    assert.equal((await next.openElement(board.pushed[0]!.elements[0]!))?.text, 'Dessiné pendant le renouvellement');
    assert.equal(await board.old.openElement(board.pushed[0]!.elements[0]!), null);
    assert.equal(titled.kid, 2);
    assert.equal(await next.openTitle(titled.sealedTitle ?? ''), 'Nouveau nom');
    session.stop();
});

test('une clé à renouveler, pour qui ne fait que lire : il lit, et ne renouvelle rien', async () => {
    const board = await staleBoard();
    boards.on('whiteboard.join', () => ({
        ...seated(board.key, board.title, { stale: true, elements: board.stored }),
        canWrite: false
    }));
    const session = await board.start();
    await waitFor(() => assert.equal(session.snapshot().status, 'synced'));
    assert.equal(session.snapshot().initial?.elements[0]?.text, SECRET);
    assert.equal(boards.calls('whiteboard.rekeyBegin').length, 0);
    session.stop();
});

test('un autre navigateur renouvelle la clé : la séance attend son annonce, puis écrit sous la clé neuve', async () => {
    const board = await staleBoard();
    boards.on('whiteboard.rekeyBegin', () => ({ state: 'busy' as const, until: Date.now() + 60_000 }));
    const session = await board.start();
    await waitFor(() => assert.equal(session.snapshot().status, 'renewing'));
    const bridge = editor();
    session.bind(bridge);
    bridge.scene.set('late', text('late'));
    session.changed();
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(board.pushed.length, 0);

    const next = await sealedBoard();
    board.rekeyedTo({
        key: next.key,
        title: await next.codec.sealTitle('Plan de table'),
        elements: [await next.codec.sealElement(text('a'))]
    });
    // Sa propre annonce ne lui apprend rien : seule celle d'un autre le fait reprendre sa place.
    server.push(WHITEBOARD_REKEYED_EVENT, { boardId: BOARD, by: session.clientId });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(session.snapshot().status, 'renewing');
    server.push(WHITEBOARD_REKEYED_EVENT, { boardId: BOARD, by: BOARD_OTHER });

    await waitFor(() => assert.equal(board.pushed.length, 1));
    assert.equal(session.snapshot().title, 'Plan de table');
    assert.equal(board.pushed[0]?.kid, 2);
    assert.deepEqual(await next.codec.openElement(board.pushed[0]!.elements[0]!), text('late'));
    assert.equal(boards.calls('whiteboard.rekey').length, 0);
    session.stop();
});

test('une poussée refusée pour sa clé : la séance reprend sa place, renouvelle, et le trait repart', async () => {
    const board = await staleBoard();
    // En entrant, la clé valait encore : le serveur n'apprend qu'ensuite que celle de l'espace a changé.
    let learnt = false;
    boards.on('whiteboard.join', () => {
        board.calls.push('join');
        const posed = board.posed();
        if (posed !== null) return seated(posed.key, posed.title, { kid: 2, elements: posed.elements, seq: 4 });
        return seated(board.key, board.title, { stale: learnt, elements: board.stored });
    });
    boards.on('whiteboard.rekeyBegin', () => ({
        state: 'open' as const,
        key: board.key,
        title: board.title,
        preview: null,
        elements: board.stored,
        fileIds: []
    }));
    boards.on('whiteboard.push', (input) => {
        if (input.kid !== 2) {
            learnt = true;
            throw staleBoardKey();
        }
        board.pushed.push({ elements: input.elements, kid: input.kid });
        return { seq: 5, accepted: input.elements.length, refused: null };
    });
    const session = await board.start();
    await waitFor(() => assert.equal(session.snapshot().status, 'synced'));
    const bridge = editor();
    session.bind(bridge);
    bridge.scene.set('mine', text('mine'));
    session.changed();

    await waitFor(() => assert.equal(board.pushed.length, 1), { timeout: 8_000 });
    const next = await codecOf(board.posed()!.key);
    assert.deepEqual(await next.openElement(board.pushed[0]!.elements[0]!), text('mine'));
    assert.equal(session.pending(), false);
    session.stop();
});

test('un renouvellement manqué reprend de lui-même', async () => {
    const board = await staleBoard();
    let tries = 0;
    boards.on('whiteboard.rekeyBegin', () => {
        tries += 1;
        if (tries === 1) throw new Refusal('conflict', 'Le renouvellement de la clé a expiré : il reprend.');
        return {
            state: 'open' as const,
            key: board.key,
            title: board.title,
            preview: null,
            elements: board.stored,
            fileIds: []
        };
    });
    const session = await board.start();
    await waitFor(() => assert.equal(session.snapshot().status, 'synced'), { timeout: 10_000 });
    assert.equal(tries, 2);
    assert.equal(session.snapshot().error, null);
    assert.equal(boards.calls('whiteboard.rekey').length, 1);
    session.stop();
});

test('le navigateur qui tenait le tour ne finit pas : la séance réessaie, et renouvelle elle-même', async () => {
    const board = await staleBoard();
    let tries = 0;
    boards.on('whiteboard.rekeyBegin', () => {
        tries += 1;
        if (tries === 1) return { state: 'busy' as const, until: Date.now() + 200 };
        return {
            state: 'open' as const,
            key: board.key,
            title: board.title,
            preview: null,
            elements: board.stored,
            fileIds: []
        };
    });
    const session = await board.start();
    await waitFor(() => assert.equal(session.snapshot().status, 'synced'), { timeout: 10_000 });
    assert.equal(tries, 2);
    assert.equal(boards.calls('whiteboard.rekey').length, 1);
    session.stop();
});

test('un titre refusé pour sa clé : la séance reprend sa place, renouvelle, et il repart sous la clé neuve', async () => {
    const board = await staleBoard();
    let learnt = false;
    boards.on('whiteboard.join', () => {
        const posed = board.posed();
        if (posed !== null) return seated(posed.key, posed.title, { kid: 2, elements: posed.elements, seq: 4 });
        return seated(board.key, board.title, { stale: learnt, elements: board.stored });
    });
    boards.on('whiteboard.rekeyBegin', () => ({
        state: 'open' as const,
        key: board.key,
        title: board.title,
        preview: null,
        elements: board.stored,
        fileIds: []
    }));
    const titles: { sealedTitle?: string; kid?: number }[] = [];
    boards.on('whiteboard.rename', (input) => {
        titles.push(input);
        if (input.kid !== 2) {
            learnt = true;
            throw staleBoardKey();
        }
        return RENAMED;
    });
    const session = await board.start();
    await waitFor(() => assert.equal(session.snapshot().status, 'synced'));

    await session.rename('Nouveau nom');
    assert.deepEqual(
        titles.map((sent) => sent.kid),
        [1, 2]
    );
    const next = await codecOf(board.posed()!.key);
    assert.equal(await next.openTitle(titles[1]!.sealedTitle ?? ''), 'Nouveau nom');
    assert.equal(await board.old.openTitle(titles[1]!.sealedTitle ?? ''), null);
    session.stop();
});

test('fermer le tableau pendant le renouvellement : ce qui a été dessiné part sous la clé neuve, puis le siège est rendu', async () => {
    const board = await staleBoard();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    boards.on('whiteboard.rekeyBegin', async () => {
        await held;
        return {
            state: 'open' as const,
            key: board.key,
            title: board.title,
            preview: null,
            elements: board.stored,
            fileIds: []
        };
    });
    boards.on('whiteboard.leave', () => {
        board.calls.push('leave');
        return {};
    });
    const session = await board.start();
    await waitFor(() => assert.equal(session.snapshot().status, 'renewing'));
    const bridge = editor();
    session.bind(bridge);
    bridge.scene.set('late', text('late'));
    session.changed();

    session.stop();
    release();
    await waitFor(() => assert.equal(board.calls.at(-1), 'leave'));
    assert.equal(board.pushed.length, 1);
    assert.equal(board.pushed[0]?.kid, 2);
    assert.deepEqual(board.calls, ['join', 'rekey', 'join', 'leave']);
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

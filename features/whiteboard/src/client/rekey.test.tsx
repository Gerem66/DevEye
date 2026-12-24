import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newItemKey, openItemKey, webCryptoProvider } from '@deveye/types/crypto';
import { fakeServer, paperCell, Refusal } from 'deveye-sdk-client/testing';

import { BOARD_KEY_CELL, type BoardSummary, type SceneElement } from '../contracts/domain';
import { sealedBoardCodec, type SealedBoardCodec } from '../contracts/sealedBoard';
import { manifest } from '../manifest';
import { api } from './api';
import { renameSealed } from './rekey';

/**
 * Renommer un tableau chiffré depuis ses réglages, hors de son éditeur : le
 * titre part sous la clé du tableau, et sous une clé neuve tirée d'ici quand
 * celle de l'espace a changé depuis.
 */

const server = fakeServer();
const boards = server.feature(manifest);

const BOARD = 7;
const SECRET = 'Texte que le serveur ne lit pas';

const summary: BoardSummary = {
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
};

const drawn: SceneElement = {
    id: 'a',
    type: 'text',
    version: 1,
    versionNonce: 10,
    isDeleted: false,
    index: 'a0',
    updated: 1_700_000_000_000,
    text: SECRET
};

async function setup(opts: { begin?: 'busy' | 'fresh' } = {}) {
    const tier = { seal: async (plain: string, label: string) => paperCell('whiteboard', label, plain) };
    const { cell, cipher } = await newItemKey(webCryptoProvider(), tier, BOARD_KEY_CELL);
    const codec = sealedBoardCodec(cipher, () => 'alias');
    const title = await codec.sealTitle('Ancien nom');
    const elements = [await codec.sealElement(drawn)];
    const calls: string[] = [];
    const renames: { sealedTitle?: string; kid?: number }[] = [];
    let posed: { key: string; elements: SceneElement[] } | null = null;

    boards.on('whiteboard.rename', (input) => {
        calls.push('rename');
        renames.push(input);
        if (input.kid !== (posed === null ? 1 : 2) || (posed === null && stale)) {
            throw new Refusal('conflict', 'La clé de ce tableau a changé : il se recharge.', { staleBoardKey: true });
        }
        return { board: summary };
    });
    boards.on('whiteboard.join', () => {
        calls.push('join');
        return {
            seq: 1,
            title: '',
            elements,
            fileIds: [],
            peers: [],
            canWrite: true,
            appearance: { background: null, theme: null },
            overQuota: false,
            channel: null,
            sealed: { key: cell, title, kid: 1, stale: true }
        };
    });
    boards.on('whiteboard.leave', () => {
        calls.push('leave');
        return {};
    });
    boards.on('whiteboard.rekeyBegin', () => {
        calls.push('begin');
        if (opts.begin === 'busy') return { state: 'busy' as const, until: Date.now() + 30_000 };
        if (opts.begin === 'fresh') return { state: 'fresh' as const };
        return { state: 'open' as const, key: cell, title, preview: null, elements, fileIds: [] };
    });
    boards.on('whiteboard.rekey', (input) => {
        calls.push('rekey');
        posed = { key: input.key, elements: input.elements };
        return { kid: 2 };
    });
    let stale = false;
    server.workspace('personal');
    await server.connect();
    return {
        codec,
        calls,
        renames,
        posed: () => posed,
        /** La clé de l'espace a changé depuis que celle du tableau a été tirée. */
        expire: () => void (stale = true)
    };
}

async function codecOf(cell: string): Promise<SealedBoardCodec> {
    const tier = await api.peekClientCipher();
    assert.ok(tier !== null);
    return sealedBoardCodec(await openItemKey(webCryptoProvider(), tier, BOARD_KEY_CELL, cell), () => 'alias-relu');
}

test('renomme sous la clé du tableau, en disant son rang', async () => {
    const board = await setup();
    await renameSealed(BOARD, 'Nouveau nom', board.codec, 1);
    assert.deepEqual(board.calls, ['rename']);
    assert.equal(board.renames[0]?.kid, 1);
    assert.equal(await board.codec.openTitle(board.renames[0]?.sealedTitle ?? ''), 'Nouveau nom');
});

test('clé à renouveler : prend un siège, tire une clé neuve, renomme sous elle, et rend le siège', async () => {
    const board = await setup();
    board.expire();
    await renameSealed(BOARD, 'Nouveau nom', board.codec, 1);

    assert.deepEqual(board.calls, ['rename', 'join', 'begin', 'rekey', 'leave', 'rename']);
    const next = await codecOf(board.posed()!.key);
    assert.equal(board.renames[1]?.kid, 2);
    assert.equal(await next.openTitle(board.renames[1]?.sealedTitle ?? ''), 'Nouveau nom');
    assert.equal(await board.codec.openTitle(board.renames[1]?.sealedTitle ?? ''), null);
    // Le dessin a suivi la clé.
    assert.equal((await next.openElement(board.posed()!.elements[0]!))?.text, SECRET);
});

for (const [state, said] of [
    ['busy', /Un autre navigateur renouvelle la clé de ce tableau/],
    ['fresh', /vient d’être renouvelée/]
] as const) {
    test(`clé à renouveler, ${state === 'busy' ? 'un autre navigateur s’en occupe' : 'un autre vient de le faire'} : le dit, sans rien renommer`, async () => {
        const board = await setup({ begin: state });
        board.expire();
        await assert.rejects(renameSealed(BOARD, 'Nouveau nom', board.codec, 1), (e: Error & { code?: string }) => {
            assert.match(e.message, said);
            assert.equal(e.code, 'conflict');
            return true;
        });
        assert.deepEqual(
            board.calls.filter((call) => call !== 'leave'),
            ['rename', 'join', 'begin']
        );
        assert.equal(board.posed(), null);
    });
}

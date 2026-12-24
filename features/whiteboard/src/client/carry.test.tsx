import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ClientMessage } from '@deveye/types';
import { newItemKey, webCryptoProvider } from '@deveye/types/crypto';
import type { ClientCipher, ItemCarryContext } from '@deveye/types/sdk/client';
import { fakeServer, paperCell, Refusal } from 'deveye-sdk-client/testing';

import { BOARD_KEY_CELL, type BoardSummary, type SceneElement } from '../contracts/domain';
import { sealedBoardCodec } from '../contracts/sealedBoard';
import { manifest } from '../manifest';
import { api } from './api';
import { carryBoard } from './carry';

/**
 * Un tableau chiffré de bout en bout porté vers un autre espace : ce navigateur
 * l'ouvre ici et l'écrit là-bas, et l'original ne part qu'une fois la copie
 * écrite.
 */

const server = fakeServer();
const boards = server.feature(manifest);

const BOARD = 7;
const COPY = 12;
const ELSEWHERE = 2;
const SECRET = 'Texte que le serveur d’ici ne lit pas';

const text: SceneElement = {
    id: 'a',
    type: 'text',
    version: 1,
    versionNonce: 10,
    isDeleted: false,
    index: 'a0',
    updated: 1_700_000_000_000,
    text: SECRET
};

const summary = (id: number): BoardSummary => ({
    id,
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
});

/** Le tableau d'ici, et ce que l'espace d'arrivée reçoit, dans l'ordre. */
async function setup(opts: { sealable?: boolean; removeFails?: boolean } = {}) {
    const tier = { seal: async (plain: string, label: string) => paperCell('whiteboard', label, plain) };
    const { cell, cipher } = await newItemKey(webCryptoProvider(), tier, BOARD_KEY_CELL);
    const codec = sealedBoardCodec(cipher, () => 'alias');
    const sealed = { key: cell, title: await codec.sealTitle('Plan de table') };
    const envelope = await codec.sealElement(text);
    const seen: string[] = [];
    const at = (frame: ClientMessage): string => (frame.workspaceId === ELSEWHERE ? 'là-bas' : 'ici');

    boards.on('whiteboard.list', () => ({ boards: [], usage: null, sealable: opts.sealable ?? true }));
    boards.on('whiteboard.join', (input, frame) => {
        seen.push(`join ${at(frame)}`);
        assert.equal(input.boardId, BOARD);
        return {
            seq: 1,
            title: '',
            elements: [envelope],
            fileIds: [],
            peers: [],
            canWrite: true,
            appearance: { background: null, theme: null },
            overQuota: false,
            channel: null,
            sealed: { ...sealed, kid: 1, stale: false }
        };
    });
    boards.on('whiteboard.previews', () => ({ previews: [], sealed: [] }));
    boards.on('whiteboard.leave', (_input, frame) => {
        seen.push(`leave ${at(frame)}`);
        return {};
    });
    const added: { title: string; sealed?: unknown; elements?: SceneElement[] }[] = [];
    boards.on('whiteboard.add', (input, frame) => {
        seen.push(`add ${at(frame)}`);
        added.push(input);
        return { board: { ...summary(COPY), title: input.title } };
    });
    boards.on('whiteboard.remove', (input, frame) => {
        seen.push(`remove ${at(frame)} ${input.boardId}`);
        if (opts.removeFails) throw new Refusal('forbidden', 'Vous ne pouvez pas supprimer ce tableau.');
        return { boardId: input.boardId };
    });
    server.workspace('personal');
    await server.connect();
    const here = await api.clientCipher();
    const reports: number[] = [];
    const ctx = (over: Partial<ItemCarryContext>): ItemCarryContext => ({
        itemId: String(BOARD),
        to: { instanceId: null, workspaceId: ELSEWHERE },
        here,
        there: null,
        leave: false,
        unlockedThere: (run) => run(),
        signal: new AbortController().signal,
        report: (value) => reports.push(value),
        ...over
    });
    return { ctx, here, seen, added, reports };
}

test('copié dans un espace sans clés de navigateur : écrit là-bas en clair, l’original reste', async () => {
    const { ctx, seen, added, reports } = await setup();
    assert.equal(await carryBoard(ctx({})), String(COPY));
    assert.deepEqual(seen, ['join ici', 'add là-bas', 'leave ici']);
    assert.equal(added[0]?.title, 'Plan de table');
    assert.equal(added[0]?.sealed, undefined);
    assert.deepEqual(added[0]?.elements, [text]);
    assert.equal(reports.at(-1), 1);
});

test('déplacé : l’original n’est supprimé d’ici qu’une fois la copie écrite', async () => {
    const { ctx, seen } = await setup();
    await carryBoard(ctx({ leave: true }));
    assert.deepEqual(seen, ['join ici', 'add là-bas', 'leave ici', `remove ici ${BOARD}`]);
});

test('vers des clés de navigateur : scellé là-bas sous une clé neuve, rien en clair', async () => {
    const { ctx, here, seen, added } = await setup();
    await carryBoard(ctx({ there: here }));
    assert.deepEqual(seen, ['join ici', 'add là-bas', 'leave ici']);
    assert.equal(added[0]?.title, '');
    assert.equal(JSON.stringify(added[0]).includes(SECRET), false);
    assert.equal(added[0]?.elements?.[0]?.type, 'sealed');
});

test('là où les tableaux chiffrés sont interdits, refuse avant d’avoir rien lu', async () => {
    const { ctx, here, seen } = await setup({ sealable: false });
    await assert.rejects(carryBoard(ctx({ there: here })), { code: 'conflict', message: /désactivés là-bas/ });
    assert.deepEqual(seen, []);
});

test('vers un compte dont le serveur garderait la clé, refuse plutôt que d’affaiblir', async () => {
    const { ctx, here, seen } = await setup();
    const kept: ClientCipher = { ...here, protection: 'zeroKnowledge' };
    const escrowed: ClientCipher = { ...here, protection: 'escrowed' };
    await assert.rejects(carryBoard(ctx({ here: kept, there: escrowed })), {
        code: 'conflict',
        message: /n’est pas chiffré par mot de passe/
    });
    assert.deepEqual(seen, []);
});

test('un original qui ne se supprime pas : la copie reste, et l’écran le dit', async () => {
    const { ctx, seen } = await setup({ removeFails: true });
    await assert.rejects(carryBoard(ctx({ leave: true })), {
        code: 'conflict',
        message: /supprimez-le depuis la liste/
    });
    assert.deepEqual(seen, ['join ici', 'add là-bas', 'leave ici', `remove ici ${BOARD}`]);
});

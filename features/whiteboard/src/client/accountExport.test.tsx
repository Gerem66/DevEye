import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ClientMessage } from '@deveye/types';
import { newItemKey, webCryptoProvider } from '@deveye/types/crypto';
import type { ClientAccountExportContext } from '@deveye/types/sdk/client';
import { fakeServer, paperCell, Refusal } from 'deveye-sdk-client/testing';

import { BOARD_KEY_CELL, type BoardSummary, type SceneElement } from '../contracts/domain';
import { sealedBoardCodec } from '../contracts/sealedBoard';
import { manifest } from '../manifest';
import { exportSealedBoards } from './accountExport';
import { api } from './api';
import { parseExcalidraw } from './importFile';

/**
 * L'export du compte, côté navigateur : chaque tableau scellé du titulaire
 * devient un `.excalidraw` que l'import relit, et rien d'autre ne sort.
 */

const server = fakeServer();
const boards = server.feature(manifest);

const HOME = 1;
const TEAM = 2;
const SEALED = 7;
const SECRET = 'Texte que le serveur ne lit pas';
const PNG =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

const element = (id: string, over: Partial<SceneElement>): SceneElement => ({
    id,
    type: 'text',
    version: 1,
    versionNonce: 10,
    isDeleted: false,
    index: 'a0',
    updated: 1_700_000_000_000,
    ...over
});
const text = element('texte', { text: SECRET });
const image = element('image', { type: 'image', fileId: 'excalidraw-1' });

const summary = (id: number, over: Partial<BoardSummary> = {}): BoardSummary => ({
    id,
    title: '',
    createdAt: 1_700_000_000,
    updatedAt: 1_700_000_500,
    updatedBy: 1,
    byteSize: 0,
    hasPreview: false,
    previewVersion: 0,
    foreign: false,
    theme: null,
    background: null,
    sealed: null,
    ...over
});

interface Written {
    workspaceId: number;
    path: string;
    text: string;
    mtime: number | undefined;
}

async function setup(opts: { images?: boolean; lockedOnce?: boolean; strangerKey?: boolean; noKey?: boolean } = {}) {
    const tier = { seal: async (plain: string, label: string) => paperCell('whiteboard', label, plain) };
    const { cell, cipher } = await newItemKey(webCryptoProvider(), tier, BOARD_KEY_CELL);
    const codec = sealedBoardCodec(cipher, () => 'alias-1');
    const seal = { key: cell, title: await codec.sealTitle('Plan : table/1') };
    const envelopes = [await codec.sealElement(text), await codec.sealElement(image)];
    const stored = await codec.sealFile({ id: 'excalidraw-1', mimeType: 'image/png', dataURL: PNG });
    assert.ok(stored);
    const stranger = (await newItemKey(webCryptoProvider(), tier, 'autre.cellule')).cell;
    const seen: string[] = [];
    const at = (frame: ClientMessage): string => (frame.workspaceId === TEAM ? 'équipe' : 'perso');
    let locked = opts.lockedOnce === true;

    boards.on('whiteboard.list', (_input, frame) => ({
        boards:
            frame.workspaceId === TEAM
                ? [summary(20, { title: 'Rétro' })]
                : [
                      summary(3, { title: 'Ordinaire' }),
                      summary(SEALED, { sealed: { key: cell, title: seal.title, kid: 1 } }),
                      summary(9, { sealed: { key: cell, title: seal.title, kid: 1 }, foreign: true })
                  ],
        usage: null,
        sealable: frame.workspaceId !== TEAM
    }));
    boards.on('whiteboard.join', (input, frame) => {
        if (locked) {
            locked = false;
            throw new Refusal('locked', 'Session verrouillée');
        }
        seen.push(`join ${at(frame)} ${input.boardId}`);
        return {
            seq: 1,
            title: '',
            elements: envelopes,
            fileIds: [stored.fileId],
            peers: [],
            canWrite: true,
            appearance: { background: '#fff', theme: 'dark' as const },
            overQuota: false,
            channel: null,
            sealed: { ...seal, kid: 1, stale: false, ...(opts.strangerKey ? { key: stranger } : {}) }
        };
    });
    boards.on('whiteboard.previews', () => {
        seen.push('previews');
        return { previews: [], sealed: [] };
    });
    boards.on('whiteboard.files', (input) => {
        seen.push(`files ${input.boardId}`);
        return { files: [], sealed: [{ id: stored.fileId, data: stored.sealed, created: 1 }], missing: [], more: [] };
    });
    boards.on('whiteboard.leave', (input) => {
        seen.push(`leave ${input.boardId}`);
        return {};
    });
    server.workspace('personal');
    await server.connect();
    const here = await api.clientCipher();

    const written: Written[] = [];
    let unlocks = 0;
    const file =
        (workspaceId: number): ClientAccountExportContext['workspaces'][number]['file'] =>
        async (path, bytes, o) => {
            const chunks: Uint8Array[] = [];
            for await (const chunk of bytes instanceof Uint8Array ? [bytes] : bytes) chunks.push(chunk);
            written.push({ workspaceId, path, text: Buffer.concat(chunks).toString('utf8'), mtime: o?.mtime });
        };
    const ctx: ClientAccountExportContext = {
        workspaces: [
            {
                id: HOME,
                kind: 'personal',
                opener: async () => (opts.noKey ? null : { open: here.open, tryOpen: here.tryOpen }),
                file: file(HOME)
            },
            { id: TEAM, kind: 'shared', opener: async () => null, file: file(TEAM) }
        ],
        includes: (key) => key !== 'images' || opts.images !== false,
        unlocked: async (run) => {
            try {
                return await run();
            } catch (e) {
                if ((e as { code?: string }).code !== 'locked') throw e;
                unlocks += 1;
                return run();
            }
        }
    };
    return { ctx, written, seen, unlocks: () => unlocks };
}

test('écrit le .excalidraw de chaque tableau scellé du titulaire, que l’import relit', async () => {
    const { ctx, written, seen } = await setup();
    await exportSealedBoards(ctx);

    assert.deepEqual(
        written.map((w) => [w.workspaceId, w.path, w.mtime]),
        [[HOME, `Plan _ table_1 (${SEALED}).excalidraw`, 1_700_000_500]]
    );
    const back = parseExcalidraw(written[0].path, written[0].text);
    assert.equal(back.title, `Plan _ table_1 (${SEALED})`);
    assert.deepEqual(back.elements, [text, image]);
    assert.deepEqual(back.files, [{ id: 'excalidraw-1', mimeType: 'image/png', dataURL: PNG }]);
    assert.deepEqual(back.appearance, { background: '#fff', theme: 'dark' });
    // Ni le tableau ordinaire, ni celui d'un autre espace ; et le siège est rendu.
    assert.deepEqual(seen, [`join perso ${SEALED}`, `files ${SEALED}`, `leave ${SEALED}`]);
});

test('sans les images quand le titulaire les a laissées de côté : aucune n’est même lue', async () => {
    const { ctx, written, seen } = await setup({ images: false });
    await exportSealedBoards(ctx);
    const back = parseExcalidraw(written[0].path, written[0].text);
    assert.deepEqual(back.elements, [text, image]);
    assert.deepEqual(back.files, []);
    assert.equal(seen.includes(`files ${SEALED}`), false);
});

test('rouvre la session quand le tableau répond « verrouillé », sans rien perdre', async () => {
    const { ctx, written, unlocks } = await setup({ lockedOnce: true });
    await exportSealedBoards(ctx);
    assert.equal(unlocks(), 1);
    assert.equal(written.length, 1);
});

test('un tableau que ce navigateur n’ouvre pas est compté, et son siège rendu', async () => {
    const { ctx, written, seen } = await setup({ strangerKey: true });
    await assert.rejects(
        exportSealedBoards(ctx),
        /1 tableau\(x\) chiffré\(s\) de bout en bout n’ont pas pu être écrits/
    );
    assert.deepEqual(written, []);
    assert.deepEqual(seen, [`join perso ${SEALED}`, `leave ${SEALED}`]);
});

test('sans clé pour l’espace, rien n’est demandé au tableau et le manque se dit', async () => {
    const { ctx, written, seen } = await setup({ noKey: true });
    await assert.rejects(exportSealedBoards(ctx), /1 tableau\(x\)/);
    assert.deepEqual(written, []);
    assert.deepEqual(seen, []);
});

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { z, ZodType } from 'zod';

import type { SdkCipher, SdkFeatureContext, SdkQuota } from '@deveye/types/sdk/server';
import { createTestContext, paperCell, type TestContextOverrides } from '@deveye/types/sdk/testing';

import {
    whiteboardAdd,
    whiteboardDuplicate,
    whiteboardFileAdd,
    whiteboardFiles,
    whiteboardJoin,
    whiteboardList,
    whiteboardPreviews,
    whiteboardPush,
    whiteboardRemove,
    whiteboardRename,
    whiteboardSetAppearance,
    whiteboardSetPreview
} from '../contracts/commands';
import type { SceneElement } from '../contracts/domain';
import { SEALED_LABEL, setRuntime, type WhiteboardRuntime } from './_shared';
import { env } from './env';
import { whiteboardHandlers } from './handlers';
import { serverEntry } from './index';
import type { BoardRow, WhiteboardRepo } from './repo';
import { createSceneStore } from './scene';
import { Sessions } from './session/sessions';

/**
 * Les handlers sur le harnais du SDK, pour ce qu'un tableau scellé change : ce
 * qui arrive en clair est refusé, le serveur garde la porte d'une session
 * verrouillée, et rien ne le projette, ne le copie ni ne le duplique.
 *
 * Le navigateur scelle sous la clé du tableau : ici des blobs de la bonne
 * forme, que personne n'ouvre. L'étage ouvert du harnais est l'identité, si
 * bien que la ligne se relit telle que le serveur la range.
 */

function handlerFor<C extends { command: string; input: ZodType; output: ZodType }>(contract: C) {
    const def = whiteboardHandlers.find((h) => h.command === contract.command);
    assert.ok(def, `handler ${contract.command} manquant`);
    return def.handler as (
        ctx: SdkFeatureContext<WhiteboardRepo>,
        input: z.output<C['input']>
    ) => Promise<z.input<C['output']>>;
}

/** Un blob de la forme qu'un navigateur scelle sous la clé d'un tableau. */
const sealedText = (seed: string): string => `I1.${seed.repeat(40).slice(0, 40)}`;

const KEY = paperCell('la clé du tableau');
const TITLE = sealedText('t');
const PREVIEW = 'data:image/webp;base64,UklGRhIAAABXRUJQVlA4TAYAAAAvQWxvAGs=';
const CLIENT = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

const clear = (id: string): SceneElement => ({
    id,
    type: 'text',
    version: 1,
    versionNonce: 10,
    isDeleted: false,
    index: 'a0',
    updated: 0,
    text: 'en clair'
});

const envelope = (id: string): SceneElement => ({
    id,
    type: 'sealed',
    version: 1,
    versionNonce: 10,
    isDeleted: false,
    index: 'a0',
    updated: 0,
    sealed: sealedText('e')
});

interface StoredBoard extends BoardRow {
    scene: string;
    preview: string | null;
}

/** Un dépôt en mémoire : ce que les handlers d'un tableau scellé touchent, rien de plus. */
function fakeRepo() {
    const boards: StoredBoard[] = [];
    const repo = {
        boards: {
            listVisible: async (workspaceId: number) => boards.filter((b) => b.workspace_id === workspaceId),
            findVisible: async (id: number, workspaceId: number) =>
                boards.find((b) => b.id === id && b.workspace_id === workspaceId) ?? null,
            findById: async (id: number) => boards.find((b) => b.id === id) ?? null,
            storedBytesIn: async () => 0,
            async create(input: Parameters<WhiteboardRepo['boards']['create']>[0]) {
                boards.push({
                    id: boards.length + 1,
                    workspace_id: input.workspaceId,
                    user_id: input.userId,
                    updated_by: input.userId,
                    content: input.content,
                    scene: input.scene,
                    scene_bytes: input.sceneBytes,
                    version: 1,
                    preview: null,
                    preview_bytes: 0,
                    preview_version: 0,
                    has_preview: 0,
                    files_bytes: 0,
                    background: input.appearance.background,
                    theme: input.appearance.theme,
                    board_key: input.boardKey,
                    created: input.at,
                    updated: input.at
                });
                return boards.length;
            },
            async rename(id: number, _workspaceId: number, content: string) {
                const board = boards.find((b) => b.id === id);
                if (board) board.content = content;
                return board !== undefined;
            },
            async loadScene(id: number) {
                const board = boards.find((b) => b.id === id);
                if (!board) return null;
                return {
                    id,
                    workspace_id: board.workspace_id,
                    scene: board.scene,
                    version: board.version,
                    sealed: board.board_key === null ? 0 : 1
                };
            },
            async saveScene(input: Parameters<WhiteboardRepo['boards']['saveScene']>[0]) {
                const board = boards.find((b) => b.id === input.id && b.version === input.baseVersion);
                if (!board) return false;
                Object.assign(board, { scene: input.scene, scene_bytes: input.sceneBytes, version: board.version + 1 });
                return true;
            },
            setAppearance: async () => true,
            async setPreview(id: number, _workspaceId: number, preview: string, bytes: number) {
                const board = boards.find((b) => b.id === id);
                if (board) Object.assign(board, { preview, preview_bytes: bytes, has_preview: 1 });
                return board !== undefined;
            },
            previews: async (ids: readonly number[]) =>
                boards
                    .filter((b) => ids.includes(b.id) && b.preview !== null)
                    .map((b) => ({
                        id: b.id,
                        workspace_id: b.workspace_id,
                        preview: b.preview ?? '',
                        sealed: b.board_key === null ? 0 : 1
                    })),
            async remove(id: number) {
                const at = boards.findIndex((b) => b.id === id);
                if (at >= 0) boards.splice(at, 1);
                return at >= 0;
            }
        },
        files: {
            listOf: async () => [],
            find: async () => null,
            findMany: async () => [],
            objectKeysOf: async () => [],
            reconcileOrphans: async () => undefined
        }
    };
    return { boards, repo: repo as unknown as WhiteboardRepo };
}

const identity: SdkCipher = {
    encrypt: (plain: string) => Promise.resolve(plain),
    decrypt: (blob: string) => Promise.resolve(blob),
    tryDecrypt: (blob: string) => Promise.resolve(blob)
} as SdkCipher;

const noQuota = { assert: async () => undefined, usage: async () => null } as unknown as SdkQuota;

function bench(overrides: TestContextOverrides<WhiteboardRepo> = {}) {
    const { boards, repo } = fakeRepo();
    const sessions = new Sessions({
        store: createSceneStore({ repo, cipherFor: () => identity, quotaFor: () => noQuota }),
        publishTo: () => undefined,
        changed: () => undefined,
        mayFollow: () => Promise.resolve(true),
        logger: { info() {}, warn() {}, error() {}, debug() {} } as never
    });
    setRuntime({
        sessions,
        cipherFor: () => identity,
        quotaFor: () => noQuota,
        storageProblem: async () => null,
        objects: { delete: async () => undefined }
    } as unknown as WhiteboardRuntime);
    const ctxOf = (over: TestContextOverrides<WhiteboardRepo> = {}) =>
        createTestContext<WhiteboardRepo>({
            repo,
            kind: 'personal',
            quotas: serverEntry.quotas,
            ...overrides,
            ...over
        });
    return { boards, repo, ctx: ctxOf(), ctxOf, locked: () => ctxOf({ unlocked: false }) };
}

const add = handlerFor(whiteboardAdd);
const seal = { key: KEY, title: TITLE };

afterEach(() => setRuntime(null));

describe('whiteboard.add, tableau scellé', () => {
    it('range la clé et le titre tels que le navigateur les a scellés, et rend le tableau scellé', async () => {
        const b = bench();
        const { board } = await add(b.ctx, { title: '', sealed: seal, elements: [envelope('a')] });
        assert.equal(board.title, '');
        assert.deepEqual(board.sealed, { key: KEY, title: TITLE });
        assert.equal(b.boards[0].board_key, KEY);
        assert.equal(b.boards[0].content, JSON.stringify({ title: TITLE }));
        assert.deepEqual(b.ctx.recorded.audits, [
            { action: 'whiteboard.add', description: 'Tableau blanc chiffré de bout en bout créé' }
        ]);
    });

    it('refuse un titre ou un élément en clair, et une enveloppe dans un tableau ordinaire', async () => {
        const b = bench();
        await assert.rejects(add(b.ctx, { title: 'Budget', sealed: seal }), { code: 'validation' });
        await assert.rejects(add(b.ctx, { title: '', sealed: seal, elements: [clear('a')] }), {
            code: 'validation'
        });
        await assert.rejects(add(b.ctx, { title: 'Budget', elements: [envelope('a')] }), { code: 'validation' });
        assert.equal(b.boards.length, 0);
    });

    it('refuse une clé scellée sous une clé qui n’est plus la courante, et une session verrouillée', async () => {
        const b = bench();
        await assert.rejects(add(b.ctx, { title: '', sealed: { ...seal, key: paperCell('clé', 2) } }), {
            code: 'conflict'
        });
        await assert.rejects(add(b.locked(), { title: '', sealed: seal }), { code: 'locked' });
        assert.equal(b.boards.length, 0);
    });

    it('n’en crée ni dans un espace partagé, ni sur un serveur qui les interdit', async () => {
        const b = bench();
        const shared = b.ctxOf({ kind: 'shared' });
        await assert.rejects(add(shared, { title: '', sealed: seal }), { code: 'validation' });
        const list = handlerFor(whiteboardList);
        assert.equal((await list(shared, {})).sealable, false);
        assert.equal((await list(b.ctx, {})).sealable, true);

        const flags = env as { WHITEBOARD_SEALED_BOARDS: boolean };
        flags.WHITEBOARD_SEALED_BOARDS = false;
        try {
            await assert.rejects(add(b.ctx, { title: '', sealed: seal }), { code: 'forbidden' });
            assert.equal((await list(b.ctx, {})).sealable, false);
            // Un tableau ordinaire se crée toujours.
            assert.equal((await add(b.ctx, { title: 'Budget' })).board.sealed, null);
        } finally {
            flags.WHITEBOARD_SEALED_BOARDS = true;
        }
    });
});

describe('un tableau scellé, une fois créé', () => {
    async function withBoards() {
        const b = bench();
        const sealed = (await add(b.ctx, { title: '', sealed: seal, elements: [envelope('a')] })).board.id;
        const ordinary = (await add(b.ctx, { title: 'Budget' })).board.id;
        return { ...b, sealed, ordinary };
    }

    it('se renomme par un titre scellé, et un tableau ordinaire par un titre en clair', async () => {
        const b = await withBoards();
        const rename = handlerFor(whiteboardRename);
        const next = sealedText('n');
        const { board } = await rename(b.ctx, { boardId: b.sealed, title: '', sealedTitle: next });
        assert.deepEqual(board.sealed, { key: KEY, title: next });
        await assert.rejects(rename(b.ctx, { boardId: b.sealed, title: 'Budget' }), { code: 'validation' });
        await assert.rejects(rename(b.ctx, { boardId: b.sealed, title: 'Budget', sealedTitle: next }), {
            code: 'validation'
        });
        await assert.rejects(rename(b.ctx, { boardId: b.ordinary, title: '', sealedTitle: next }), {
            code: 'validation'
        });
        assert.equal((await rename(b.ctx, { boardId: b.ordinary, title: 'Plan' })).board.title, 'Plan');
    });

    it('garde un aperçu scellé, rendu à part de ceux que le serveur lit', async () => {
        const b = await withBoards();
        const setPreview = handlerFor(whiteboardSetPreview);
        const previews = handlerFor(whiteboardPreviews);
        const sealedPreview = sealedText('p');
        await setPreview(b.ctx, { boardId: b.sealed, sealed: sealedPreview });
        await setPreview(b.ctx, { boardId: b.ordinary, dataURL: PREVIEW });
        await assert.rejects(setPreview(b.ctx, { boardId: b.sealed, dataURL: PREVIEW }), { code: 'validation' });
        await assert.rejects(setPreview(b.ctx, { boardId: b.ordinary, sealed: sealedPreview }), {
            code: 'validation'
        });
        await assert.rejects(setPreview(b.ctx, { boardId: b.sealed, dataURL: PREVIEW, sealed: sealedPreview }), {
            code: 'validation'
        });

        const boardIds = [b.sealed, b.ordinary];
        assert.deepEqual(await previews(b.ctx, { boardIds }), {
            previews: [{ boardId: b.ordinary, dataURL: PREVIEW }],
            sealed: [{ boardId: b.sealed, preview: sealedPreview }]
        });
        // Session verrouillée : l'aperçu scellé ne sort pas, l'autre si.
        assert.deepEqual(await previews(b.locked(), { boardIds }), {
            previews: [{ boardId: b.ordinary, dataURL: PREVIEW }],
            sealed: []
        });
    });

    it('entre en séance avec sa clé et son titre scellés, et n’y reçoit que des enveloppes', async () => {
        const b = await withBoards();
        const join = handlerFor(whiteboardJoin);
        const push = handlerFor(whiteboardPush);
        const joined = await join(b.ctx, { boardId: b.sealed, clientId: CLIENT });
        assert.equal(joined.title, '');
        assert.deepEqual(joined.sealed, { key: KEY, title: TITLE });
        assert.deepEqual(
            joined.elements.map((el) => el.type),
            ['sealed']
        );
        const pushed = { boardId: b.sealed, clientId: CLIENT };
        assert.equal((await push(b.ctx, { ...pushed, elements: [envelope('b')] })).accepted, 1);
        await assert.rejects(push(b.ctx, { ...pushed, elements: [clear('c')] }), { code: 'validation' });

        const other = await join(b.ctx, { boardId: b.ordinary, clientId: CLIENT });
        assert.deepEqual([other.title, other.sealed], ['Budget', null]);
        // Ses curseurs passent par un canal que le serveur relaie sans le lire.
        assert.deepEqual(b.ctx.recorded.cursorSeats, [
            { key: String(b.sealed), sealed: true },
            { key: String(b.ordinary), sealed: false }
        ]);
    });

    it('n’accepte une image qu’en un seul habit : scellée, ou en clair', async () => {
        const b = await withBoards();
        const fileAdd = handlerFor(whiteboardFileAdd);
        const dataURL = 'data:image/png;base64,iVBORw0KGgo=';
        const sealedImage = Buffer.alloc(64, 3).toString('base64');
        for (const boardId of [b.sealed, b.ordinary]) {
            await assert.rejects(
                fileAdd(b.ctx, { boardId, fileId: 'f1', mimeType: 'image/png', dataURL, sealed: sealedImage }),
                { code: 'validation' }
            );
            await assert.rejects(fileAdd(b.ctx, { boardId, fileId: 'f1' }), { code: 'validation' });
        }
        await assert.rejects(fileAdd(b.ctx, { boardId: b.sealed, fileId: 'f1', mimeType: 'image/png', dataURL }), {
            code: 'validation'
        });
        await assert.rejects(fileAdd(b.ctx, { boardId: b.ordinary, fileId: 'f1', sealed: sealedImage }), {
            code: 'validation'
        });
    });

    it('ferme sa porte à une session verrouillée, sans toucher aux tableaux ordinaires', async () => {
        const b = await withBoards();
        const locked = b.locked();
        const boardId = b.sealed;
        const refused = { code: 'locked' };

        await assert.rejects(handlerFor(whiteboardJoin)(locked, { boardId, clientId: CLIENT }), refused);
        await assert.rejects(
            handlerFor(whiteboardPush)(locked, { boardId, clientId: CLIENT, elements: [envelope('z')] }),
            { code: 'conflict' }
        );
        await assert.rejects(handlerFor(whiteboardRename)(locked, { boardId, title: '', sealedTitle: TITLE }), refused);
        await assert.rejects(handlerFor(whiteboardSetPreview)(locked, { boardId, sealed: TITLE }), refused);
        await assert.rejects(handlerFor(whiteboardSetAppearance)(locked, { boardId, theme: 'dark' }), refused);
        await assert.rejects(handlerFor(whiteboardFiles)(locked, { boardId, fileIds: ['f1'] }), refused);
        await assert.rejects(handlerFor(whiteboardFileAdd)(locked, { boardId, fileId: 'f1', sealed: 'AAAA' }), refused);
        await assert.rejects(handlerFor(whiteboardRemove)(locked, { boardId }), refused);
        assert.equal(b.boards.length, 2);

        // La liste ne rend pas même les enveloppes, et dit pourquoi.
        const { boards } = await handlerFor(whiteboardList)(locked, {});
        assert.deepEqual(
            boards.map((board) => [board.id, board.title, board.sealed]),
            [
                [b.sealed, '', { locked: true }],
                [b.ordinary, 'Budget', null]
            ]
        );
        assert.equal(
            (await handlerFor(whiteboardRename)(locked, { boardId: b.ordinary, title: 'Plan' })).board.title,
            'Plan'
        );
    });

    it('laisse dessiner qui s’est assis session déverrouillée, sans rien redemander', async () => {
        const b = await withBoards();
        const boardId = b.sealed;
        await handlerFor(whiteboardJoin)(b.ctx, { boardId, clientId: CLIENT });
        // Un compte qui valide chaque action : sa session est de nouveau verrouillée dès la commande suivante.
        const locked = b.locked();

        const pushed = await handlerFor(whiteboardPush)(locked, {
            boardId,
            clientId: CLIENT,
            elements: [envelope('z')]
        });
        assert.equal(pushed.accepted, 1);
        await handlerFor(whiteboardSetPreview)(locked, { boardId, sealed: TITLE });
        await handlerFor(whiteboardSetAppearance)(locked, { boardId, theme: 'dark' });
        assert.deepEqual((await handlerFor(whiteboardFiles)(locked, { boardId, fileIds: ['f1'] })).missing, ['f1']);

        // Ce qui ne vient pas de l'éditeur ouvert redemande le mot de passe, assis ou non.
        const refused = { code: 'locked' };
        await assert.rejects(handlerFor(whiteboardRename)(locked, { boardId, title: '', sealedTitle: TITLE }), refused);
        await assert.rejects(handlerFor(whiteboardRemove)(locked, { boardId }), refused);
        await assert.rejects(handlerFor(whiteboardJoin)(locked, { boardId, clientId: OTHER }), refused);
        // Revenir à son propre siège (une trame perdue, un onglet réveillé) ne redemande rien.
        assert.equal((await handlerFor(whiteboardJoin)(locked, { boardId, clientId: CLIENT })).sealed?.key, KEY);
    });

    it('ne se duplique ni ne se projette par le serveur, qui confie sa copie au navigateur, et ne dit pas son titre', async () => {
        const b = await withBoards();
        await assert.rejects(handlerFor(whiteboardDuplicate)(b.ctx, { boardId: b.sealed }), {
            code: 'validation'
        });
        const items = serverEntry.items!;
        assert.equal(await items.shareable!(b.repo, String(b.sealed), 1), false);
        assert.equal(await items.shareable!(b.repo, String(b.ordinary), 1), true);
        assert.equal(await items.shareable!(b.repo, '99', 1), false);
        assert.equal(await items.labelOf(b.repo, identity, String(b.sealed), 1), SEALED_LABEL);
        assert.equal(await items.labelOf(b.repo, identity, String(b.ordinary), 1), 'Budget');

        const plan = await items.copy!.plan!({ repo: b.repo, itemId: String(b.sealed), workspaceId: 1 } as never);
        // Le serveur ne lit pas le tableau scellé : il confie sa copie au navigateur.
        assert.deepEqual(plan, { blockers: [], drops: [], byClient: true });
        const free = await items.copy!.plan!({ repo: b.repo, itemId: String(b.ordinary), workspaceId: 1 } as never);
        assert.deepEqual(free.blockers, []);
        assert.equal(free.byClient, undefined);
    });
});

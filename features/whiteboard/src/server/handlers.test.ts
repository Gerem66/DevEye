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
    whiteboardRekey,
    whiteboardRekeyBegin,
    whiteboardRekeyFile,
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
import type { BoardRow, FileRow, WhiteboardRepo } from './repo';
import { createSceneStore } from './scene';
import { KEY_RECHECK_MS, Sessions } from './session/sessions';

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

const envelope = (id: string, over: Partial<SceneElement> = {}): SceneElement => ({
    id,
    type: 'sealed',
    version: 1,
    versionNonce: 10,
    isDeleted: false,
    index: 'a0',
    updated: 0,
    sealed: sealedText('e'),
    ...over
});

interface StoredBoard extends BoardRow {
    scene: string;
    preview: string | null;
}

/** Un dépôt en mémoire : ce que les handlers d'un tableau scellé touchent, rien de plus. */
function fakeRepo() {
    const boards: StoredBoard[] = [];
    const files: FileRow[] = [];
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
                    key_kid: input.keyKid,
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
                    sealed: board.board_key === null ? 0 : 1,
                    board_key: board.board_key,
                    key_kid: board.key_kid
                };
            },
            async saveScene(input: Parameters<WhiteboardRepo['boards']['saveScene']>[0]) {
                const board = boards.find((b) => b.id === input.id && b.version === input.baseVersion);
                if (!board) return false;
                Object.assign(board, { scene: input.scene, scene_bytes: input.sceneBytes, version: board.version + 1 });
                return true;
            },
            async rekey(input: Parameters<WhiteboardRepo['boards']['rekey']>[0]) {
                const board = boards.find((b) => b.id === input.id && b.version === input.baseVersion);
                if (!board || board.board_key === null) return false;
                Object.assign(board, {
                    board_key: input.boardKey,
                    key_kid: input.keyKid,
                    content: input.content,
                    scene: input.scene,
                    scene_bytes: input.sceneBytes,
                    version: board.version + 1,
                    preview: input.preview,
                    preview_bytes: input.previewBytes,
                    has_preview: input.preview === null ? 0 : 1
                });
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
            listOf: async (boardId: number) => files.filter((f) => f.board_id === boardId),
            find: async (boardId: number, fileId: string) =>
                files.find((f) => f.board_id === boardId && f.file_id === fileId) ?? null,
            findMany: async (boardId: number, fileIds: readonly string[]) =>
                files.filter((f) => f.board_id === boardId && fileIds.includes(f.file_id)),
            async insert(input: Parameters<WhiteboardRepo['files']['insert']>[0]) {
                files.push({
                    id: files.length + 1,
                    board_id: input.boardId,
                    file_id: input.fileId,
                    mime: input.mime,
                    bytes: input.bytes,
                    object_key: input.objectKey,
                    created: input.at,
                    orphaned_at: input.orphaned ? input.at : null
                });
                return files.length;
            },
            async deleteRow(id: number) {
                const at = files.findIndex((f) => f.id === id);
                if (at >= 0) files.splice(at, 1);
            },
            objectKeysOf: async () => [],
            async reconcileOrphans(boardId: number, referenced: readonly string[], at: number) {
                for (const file of files) {
                    if (file.board_id !== boardId) continue;
                    if (referenced.includes(file.file_id)) file.orphaned_at = null;
                    else file.orphaned_at ??= at;
                }
            }
        }
    };
    return { boards, files, repo: repo as unknown as WhiteboardRepo };
}

const identity: SdkCipher = {
    encrypt: (plain: string) => Promise.resolve(plain),
    decrypt: (blob: string) => Promise.resolve(blob),
    tryDecrypt: (blob: string) => Promise.resolve(blob)
} as SdkCipher;

const noQuota = { assert: async () => undefined, usage: async () => null } as unknown as SdkQuota;

function bench(overrides: TestContextOverrides<WhiteboardRepo> = {}) {
    const { boards, files, repo } = fakeRepo();
    const dropped: string[] = [];
    let ahead = 0;
    const sessions = new Sessions({
        store: createSceneStore({ repo, cipherFor: () => identity, quotaFor: () => noQuota }),
        publishTo: () => undefined,
        changed: () => undefined,
        mayFollow: () => Promise.resolve(true),
        logger: { info() {}, warn() {}, error() {}, debug() {} } as never,
        now: () => Date.now() + ahead
    });
    setRuntime({
        sessions,
        cipherFor: () => identity,
        quotaFor: () => noQuota,
        storageProblem: async () => null,
        keys: { files: Buffer.alloc(32, 7) },
        objects: {
            async put(_key: string, source: AsyncIterable<Uint8Array>) {
                for await (const part of source) void part;
            },
            delete: async (key: string) => void dropped.push(key)
        }
    } as unknown as WhiteboardRuntime);
    const ctxOf = (over: TestContextOverrides<WhiteboardRepo> = {}) =>
        createTestContext<WhiteboardRepo>({
            repo,
            kind: 'personal',
            quotas: serverEntry.quotas,
            ...overrides,
            ...over
        });
    return {
        boards,
        files,
        dropped,
        repo,
        ctx: ctxOf(),
        ctxOf,
        locked: () => ctxOf({ unlocked: false }),
        advance: (ms: number) => void (ahead += ms)
    };
}

const add = handlerFor(whiteboardAdd);
const seal = { key: KEY, title: TITLE };

afterEach(() => setRuntime(null));

describe('whiteboard.add, tableau scellé', () => {
    it('range la clé et le titre tels que le navigateur les a scellés, et rend le tableau scellé', async () => {
        const b = bench();
        const { board } = await add(b.ctx, { title: '', sealed: seal, elements: [envelope('a')] });
        assert.equal(board.title, '');
        assert.deepEqual(board.sealed, { key: KEY, title: TITLE, kid: 1 });
        assert.deepEqual([b.boards[0].board_key, b.boards[0].key_kid], [KEY, 1]);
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

    it('n’en crée ni là où le serveur garde la clé de l’étage, ni sur un serveur qui les interdit', async () => {
        const b = bench();
        const list = handlerFor(whiteboardList);
        // Un espace partagé dont les tableaux ne sont pas de bout en bout, un compte sans chiffrement par mot de passe.
        for (const kind of ['shared', 'personal'] as const) {
            const held = b.ctxOf({ kind, clientKeyHeld: true });
            await assert.rejects(add(held, { title: '', sealed: seal }), { code: 'validation' });
            assert.equal((await list(held, {})).sealable, false);
        }
        assert.equal((await list(b.ctx, {})).sealable, true);
        assert.equal(b.boards.length, 0);

        // Un espace partagé dont les membres se transmettent la clé : le serveur ne la garde pas.
        const endToEnd = b.ctxOf({ kind: 'shared' });
        assert.equal((await list(endToEnd, {})).sealable, true);
        assert.deepEqual((await add(endToEnd, { title: '', sealed: seal })).board.sealed, {
            key: KEY,
            title: TITLE,
            kid: 1
        });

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
        const { board } = await rename(b.ctx, { boardId: b.sealed, title: '', sealedTitle: next, kid: 1 });
        assert.deepEqual(board.sealed, { key: KEY, title: next, kid: 1 });
        await assert.rejects(rename(b.ctx, { boardId: b.sealed, title: 'Budget', kid: 1 }), { code: 'validation' });
        await assert.rejects(rename(b.ctx, { boardId: b.sealed, title: 'Budget', sealedTitle: next, kid: 1 }), {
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
        await setPreview(b.ctx, { boardId: b.sealed, sealed: sealedPreview, kid: 1 });
        await setPreview(b.ctx, { boardId: b.ordinary, dataURL: PREVIEW });
        await assert.rejects(setPreview(b.ctx, { boardId: b.sealed, dataURL: PREVIEW, kid: 1 }), {
            code: 'validation'
        });
        await assert.rejects(setPreview(b.ctx, { boardId: b.ordinary, sealed: sealedPreview }), {
            code: 'validation'
        });
        await assert.rejects(
            setPreview(b.ctx, { boardId: b.sealed, dataURL: PREVIEW, sealed: sealedPreview, kid: 1 }),
            { code: 'validation' }
        );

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
        assert.deepEqual(joined.sealed, { key: KEY, title: TITLE, kid: 1, stale: false });
        assert.deepEqual(
            joined.elements.map((el) => el.type),
            ['sealed']
        );
        const pushed = { boardId: b.sealed, clientId: CLIENT, kid: 1 };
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
                fileAdd(b.ctx, { boardId, fileId: 'f1', mimeType: 'image/png', dataURL, sealed: sealedImage, kid: 1 }),
                { code: 'validation' }
            );
            await assert.rejects(fileAdd(b.ctx, { boardId, fileId: 'f1', kid: 1 }), { code: 'validation' });
        }
        await assert.rejects(
            fileAdd(b.ctx, { boardId: b.sealed, fileId: 'f1', mimeType: 'image/png', dataURL, kid: 1 }),
            { code: 'validation' }
        );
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
            elements: [envelope('z')],
            kid: 1
        });
        assert.equal(pushed.accepted, 1);
        await handlerFor(whiteboardSetPreview)(locked, { boardId, sealed: TITLE, kid: 1 });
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

describe('la clé d’un tableau scellé, quand celle de l’étage change', () => {
    const NEW_KEY = paperCell('la clé neuve', 2);
    const staleKey = { code: 'conflict', details: { staleBoardKey: true } };
    const sealedImage = Buffer.alloc(64, 3).toString('base64');
    const join = handlerFor(whiteboardJoin);
    const push = handlerFor(whiteboardPush);
    const begin = handlerFor(whiteboardRekeyBegin);
    const rekeyFile = handlerFor(whiteboardRekeyFile);
    const rekey = handlerFor(whiteboardRekey);

    /** Un tableau tiré sous la clé d'étage 1, avec une image et un aperçu, puis l'étage passé sous la clé 2. */
    async function renewed() {
        const b = bench();
        const elements = [envelope('a'), envelope('img', { fileId: 'ancienne', index: 'a1' })];
        const boardId = (await add(b.ctx, { title: '', sealed: seal, elements })).board.id;
        await handlerFor(whiteboardFileAdd)(b.ctx, { boardId, fileId: 'ancienne', sealed: sealedImage, kid: 1 });
        await handlerFor(whiteboardSetPreview)(b.ctx, { boardId, sealed: sealedText('p'), kid: 1 });
        return { ...b, boardId, after: b.ctxOf({ clientKid: 2 }) };
    }

    it('le dit en entrant, et ne reçoit plus rien avant la clé neuve', async () => {
        const b = await renewed();
        const { boardId, after } = b;
        const joined = await join(after, { boardId, clientId: CLIENT });
        assert.deepEqual(joined.sealed, { key: KEY, title: TITLE, kid: 1, stale: true });
        // Il se lit encore : les enveloppes sortent, et ses images aussi.
        assert.equal(joined.elements.length, 2);
        assert.deepEqual((await handlerFor(whiteboardFiles)(after, { boardId, fileIds: ['x'] })).missing, ['x']);

        const seat = { boardId, clientId: CLIENT };
        await assert.rejects(push(after, { ...seat, elements: [envelope('b')], kid: 1 }), staleKey);
        await assert.rejects(
            handlerFor(whiteboardRename)(after, { boardId, title: '', sealedTitle: TITLE, kid: 1 }),
            staleKey
        );
        await assert.rejects(handlerFor(whiteboardSetPreview)(after, { boardId, sealed: TITLE, kid: 1 }), staleKey);
        await assert.rejects(
            handlerFor(whiteboardFileAdd)(after, { boardId, fileId: 'f2', sealed: sealedImage, kid: 1 }),
            staleKey
        );
        assert.equal(b.files.length, 1);
        // Le fond et le thème ne sont pas scellés : ils se règlent toujours.
        await handlerFor(whiteboardSetAppearance)(after, { boardId, theme: 'dark' });
    });

    it('l’apprend d’elle-même pendant qu’on dessine, cinq secondes au plus après le changement', async () => {
        const b = await renewed();
        const seat = { boardId: b.boardId, clientId: CLIENT };
        await join(b.ctx, seat);
        assert.equal((await push(b.ctx, { ...seat, elements: [envelope('b')], kid: 1 })).accepted, 1);

        // L'étage vient de changer de clé : la séance ne l'a pas encore relu.
        assert.equal((await push(b.after, { ...seat, elements: [envelope('c')], kid: 1 })).accepted, 1);
        b.advance(KEY_RECHECK_MS);
        await assert.rejects(push(b.after, { ...seat, elements: [envelope('d')], kid: 1 }), staleKey);
        assert.equal((await join(b.after, seat)).elements.length, 4);
    });

    it('la laisse servir tant que le serveur garde celle de l’étage : il la lirait de toute façon', async () => {
        const b = await renewed();
        const held = b.ctxOf({ clientKid: 2, clientKeyHeld: true });
        const joined = await join(held, { boardId: b.boardId, clientId: CLIENT });
        assert.deepEqual(joined.sealed, { key: KEY, title: TITLE, kid: 1, stale: false });
        const pushed = await push(held, { boardId: b.boardId, clientId: CLIENT, elements: [envelope('b')], kid: 1 });
        assert.equal(pushed.accepted, 1);
        assert.deepEqual(await begin(held, { boardId: b.boardId, clientId: CLIENT }), { state: 'fresh' });
    });

    it('refuse ce qui arrive scellé sans dire sous quel rang, ou sous un autre', async () => {
        const b = bench();
        const boardId = (await add(b.ctx, { title: '', sealed: seal })).board.id;
        const rename = handlerFor(whiteboardRename);
        await assert.rejects(rename(b.ctx, { boardId, title: '', sealedTitle: TITLE }), staleKey);
        await assert.rejects(rename(b.ctx, { boardId, title: '', sealedTitle: TITLE, kid: 2 }), staleKey);
        await assert.rejects(handlerFor(whiteboardSetPreview)(b.ctx, { boardId, sealed: TITLE, kid: 2 }), staleKey);
        await assert.rejects(
            handlerFor(whiteboardFileAdd)(b.ctx, { boardId, fileId: 'f1', sealed: sealedImage }),
            staleKey
        );
        await join(b.ctx, { boardId, clientId: CLIENT });
        await assert.rejects(push(b.ctx, { boardId, clientId: CLIENT, elements: [envelope('a')] }), staleKey);
    });

    it('se renouvelle par le navigateur d’un participant : le tour, les images, puis tout d’un geste', async () => {
        const b = await renewed();
        const { boardId, after } = b;
        const seat = { boardId, clientId: CLIENT };
        await join(after, seat);
        const turn = await begin(after, seat);
        assert.equal(turn.state, 'open');
        if (turn.state !== 'open') return;
        assert.deepEqual(
            [turn.key, turn.title, turn.preview, turn.fileIds],
            [KEY, TITLE, sealedText('p'), ['ancienne']]
        );
        assert.deepEqual(
            turn.elements.map((el) => [el.id, el.fileId ?? null]),
            [
                ['a', null],
                ['img', 'ancienne']
            ]
        );

        await join(after, { boardId, clientId: OTHER });
        assert.equal((await begin(after, { boardId, clientId: OTHER })).state, 'busy');

        await rekeyFile(after, { ...seat, fileId: 'neuve', sealed: sealedImage });
        // L'image rescellée attend la scène qui la montrera : orpheline d'ici là, et jamais comptée deux fois.
        assert.deepEqual(
            b.files.map((f) => [f.file_id, f.orphaned_at !== null]),
            [
                ['ancienne', false],
                ['neuve', true]
            ]
        );

        const fresh = turn.elements.map((el) => ({
            ...el,
            sealed: sealedText('n'),
            ...(el.fileId == null ? {} : { fileId: 'neuve' })
        }));
        const done = await rekey(after, {
            ...seat,
            key: NEW_KEY,
            title: sealedText('T'),
            preview: sealedText('P'),
            elements: fresh
        });
        assert.deepEqual(done, { kid: 2 });
        const row = b.boards[0];
        assert.deepEqual(
            [row.board_key, row.key_kid, row.content, row.preview, row.version],
            [NEW_KEY, 2, JSON.stringify({ title: sealedText('T') }), sealedText('P'), 2]
        );
        // L'image de l'ancienne clé ne s'ouvre plus : elle part tout de suite, avec son objet.
        assert.deepEqual(
            b.files.map((f) => [f.file_id, f.orphaned_at]),
            [['neuve', null]]
        );
        assert.equal(b.dropped.length, 1);
        assert.deepEqual(after.recorded.audits.at(-1), {
            action: 'whiteboard.rekey',
            description: 'Clé d’un tableau blanc chiffré renouvelée'
        });

        const back = await join(after, seat);
        assert.deepEqual(back.sealed, { key: NEW_KEY, title: sealedText('T'), kid: 2, stale: false });
        assert.deepEqual(
            back.elements.map((el) => [el.id, el.sealed, el.fileId ?? null]),
            [
                ['a', sealedText('n'), null],
                ['img', sealedText('n'), 'neuve']
            ]
        );
        await assert.rejects(push(after, { ...seat, elements: [envelope('b')], kid: 1 }), staleKey);
        assert.equal((await push(after, { ...seat, elements: [envelope('b')], kid: 2 })).accepted, 1);
        assert.deepEqual(await begin(after, seat), { state: 'fresh' });
    });

    it('rend la clé neuve à l’entrée qui a lu la ligne juste avant le renouvellement', async () => {
        const b = await renewed();
        const { boardId, after } = b;
        const seat = { boardId, clientId: CLIENT };
        await join(after, seat);
        const before = { ...b.boards[0]! };
        const turn = await begin(after, seat);
        assert.equal(turn.state, 'open');
        if (turn.state !== 'open') return;
        await rekeyFile(after, { ...seat, fileId: 'neuve', sealed: sealedImage });
        const fresh = turn.elements.map((el) => ({
            ...el,
            sealed: sealedText('n'),
            ...(el.fileId == null ? {} : { fileId: 'neuve' })
        }));
        await rekey(after, { ...seat, key: NEW_KEY, title: sealedText('T'), elements: fresh });

        const find = b.repo.boards.findVisible;
        let reads = 0;
        b.repo.boards.findVisible = async (...args) => ((reads += 1) === 1 ? before : find(...args));
        const late = await join(after, { boardId, clientId: OTHER });
        // La cellule, le titre et la liste des images vont avec la scène que la séance rend.
        assert.deepEqual(late.sealed, { key: NEW_KEY, title: sealedText('T'), kid: 2, stale: false });
        assert.deepEqual(
            late.elements.map((el) => el.sealed),
            [sealedText('n'), sealedText('n')]
        );
        assert.deepEqual(late.fileIds, ['neuve']);
        assert.equal(reads, 2);
    });

    it('relit la base quand un autre serveur a renouvelé la clé sous la séance ouverte', async () => {
        const b = await renewed();
        const { boardId, after } = b;
        await join(after, { boardId, clientId: CLIENT });
        const row = b.boards[0]!;
        const elsewhere = [{ ...envelope('a'), sealed: sealedText('n') }];
        Object.assign(row, {
            board_key: NEW_KEY,
            key_kid: 2,
            version: row.version + 1,
            scene: JSON.stringify({ elements: elsewhere })
        });

        const back = await join(after, { boardId, clientId: CLIENT });
        assert.deepEqual([back.sealed?.key, back.sealed?.kid, back.sealed?.stale], [NEW_KEY, 2, false]);
        assert.deepEqual(back.elements, elsewhere);
    });

    it('ne pose une clé neuve que sous la clé courante de l’étage, à qui tient le tour', async () => {
        const b = await renewed();
        const { boardId, after } = b;
        const seat = { boardId, clientId: CLIENT };
        const sent = { ...seat, title: sealedText('T'), elements: [] };
        await join(after, seat);
        // Sans le tour.
        await assert.rejects(rekey(after, { ...sent, key: NEW_KEY }), { code: 'conflict' });
        await assert.rejects(rekeyFile(after, { ...seat, fileId: 'neuve', sealed: sealedImage }), {
            code: 'conflict'
        });
        const turn = await begin(after, seat);
        assert.equal(turn.state, 'open');
        // Sous la clé d'étage d'avant : le navigateur relit ses clés et recommence.
        await assert.rejects(rekey(after, { ...sent, key: KEY }), { code: 'conflict', details: { staleKey: true } });
        // Une scène qui n'est pas celle rendue.
        await assert.rejects(rekey(after, { ...sent, key: NEW_KEY }), { code: 'conflict' });
        assert.deepEqual([b.boards[0].board_key, b.boards[0].key_kid, b.files.length], [KEY, 1, 1]);
    });

    it('ne donne le tour ni sur un tableau ordinaire, ni à qui n’est pas assis', async () => {
        const b = await renewed();
        const ordinary = (await add(b.ctx, { title: 'Budget' })).board.id;
        await join(b.after, { boardId: ordinary, clientId: CLIENT });
        await assert.rejects(begin(b.after, { boardId: ordinary, clientId: CLIENT }), { code: 'validation' });
        await assert.rejects(begin(b.after, { boardId: b.boardId, clientId: CLIENT }), { code: 'conflict' });
    });
});

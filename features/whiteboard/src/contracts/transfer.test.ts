import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
    cellCipher,
    newItemKey,
    openItemKey,
    webCryptoProvider,
    type CellCipher,
    type CellKeys
} from '@deveye/types/crypto';

import type { BoardSummary, SceneElement, SealedFile } from './domain';
import { sealedBoardCodec, type SealedBoardCodec } from './sealedBoard';
import { openSealedBoard, writeBoard, type BoardPort, type DraftFile } from './transfer';

const provider = webCryptoProvider();

async function tierCipher(): Promise<CellCipher> {
    const keys: CellKeys = { current: 1, keys: new Map([[1, await provider.importAesKey(provider.randomBytes(32))]]) };
    return cellCipher(provider, 'whiteboard', keys);
}

let aliases = 0;
const codecFrom = async (tier: CellCipher, key: string): Promise<SealedBoardCodec> =>
    sealedBoardCodec(await openItemKey(provider, tier, 'boardKey', key), () => `alias-${++aliases}`);

async function drawSeal(tier: CellCipher): Promise<{ key: string; codec: SealedBoardCodec }> {
    const { cell, cipher } = await newItemKey(provider, tier, 'boardKey');
    return { key: cell, codec: sealedBoardCodec(cipher, () => `alias-${++aliases}`) };
}

const PNG =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const SECRET = 'Ce que le serveur ne lit pas';
/** Le rang de la clé d'étage sous laquelle l'espace d'essai range la clé d'un tableau. */
const KID = 4;

const element = (id: string, over: Partial<SceneElement> = {}): SceneElement => ({
    id,
    type: 'text',
    version: 1,
    versionNonce: 7,
    isDeleted: false,
    index: 'a0',
    updated: 1_700_000_000_000,
    text: SECRET,
    ...over
});

interface StoredBoard {
    title: string;
    sealed: { key: string; title: string } | null;
    elements: SceneElement[];
    files: Map<string, { mimeType?: string; dataURL?: string; sealed?: string }>;
    preview: { dataURL?: string; sealed?: string } | null;
}

/** Un espace, côté serveur : ce qu'il range, sans rien ouvrir. */
function space(opts: { failFileAdd?: boolean; failPreview?: boolean; filesPerAnswer?: number } = {}) {
    const boards = new Map<number, StoredBoard>();
    const seats = new Set<string>();
    const calls: string[] = [];
    /** Le rang que chaque image et chaque aperçu ont porté. */
    const kids: (number | undefined)[] = [];
    let nextId = 1;
    const board = (id: number): StoredBoard => {
        const found = boards.get(id);
        if (!found) throw Object.assign(new Error('Ce tableau n’existe plus.'), { code: 'not_found' });
        return found;
    };
    const port: BoardPort = {
        list: async () => ({ boards: [], usage: null, sealable: true }),
        async add(input) {
            calls.push('add');
            const id = nextId++;
            boards.set(id, {
                title: input.title,
                sealed: input.sealed ?? null,
                elements: [...(input.elements ?? [])],
                files: new Map(),
                preview: null
            });
            const sealed = input.sealed ? { ...input.sealed, kid: KID } : null;
            return { board: { id, title: input.title, sealed } as BoardSummary };
        },
        async join(input) {
            calls.push('join');
            const stored = board(input.boardId);
            seats.add(input.clientId);
            return {
                seq: 0,
                title: stored.title,
                elements: stored.elements,
                fileIds: [...stored.files.keys()],
                peers: [],
                canWrite: true,
                appearance: { background: '#fff', theme: null },
                overQuota: false,
                channel: null,
                sealed: stored.sealed === null ? null : { ...stored.sealed, kid: KID, stale: false }
            };
        },
        async leave(input) {
            seats.delete(input.clientId);
        },
        async files(input) {
            calls.push('files');
            const stored = board(input.boardId);
            const served = input.fileIds.slice(0, opts.filesPerAnswer ?? input.fileIds.length);
            const sealed: SealedFile[] = [];
            const missing: string[] = [];
            for (const id of served) {
                const file = stored.files.get(id);
                if (file?.sealed === undefined) missing.push(id);
                else sealed.push({ id, data: file.sealed, created: 1 });
            }
            return { files: [], sealed, missing, more: input.fileIds.slice(served.length) };
        },
        async fileAdd(input) {
            calls.push('fileAdd');
            if (opts.failFileAdd) throw Object.assign(new Error('Stockage plein.'), { code: 'quota_exceeded' });
            kids.push(input.kid);
            board(input.boardId).files.set(input.fileId, {
                mimeType: input.mimeType,
                dataURL: input.dataURL,
                sealed: input.sealed
            });
        },
        async previews(input) {
            const stored = board(input.boardIds[0]!).preview;
            return {
                previews: stored?.dataURL ? [{ boardId: input.boardIds[0]!, dataURL: stored.dataURL }] : [],
                sealed: stored?.sealed ? [{ boardId: input.boardIds[0]!, preview: stored.sealed }] : []
            };
        },
        async setPreview(input) {
            calls.push('setPreview');
            if (opts.failPreview) throw Object.assign(new Error('Aperçu trop lourd.'), { code: 'validation' });
            kids.push(input.kid);
            board(input.boardId).preview = { dataURL: input.dataURL, sealed: input.sealed };
        },
        async remove(input) {
            calls.push('remove');
            boards.delete(input.boardId);
        },
        unlocked: (run) => run(),
        seat: () => `seat-${seats.size + calls.length}`
    };
    return { port, boards, seats, calls, kids };
}

/** Un tableau scellé dans `home` : un texte, une image montrée, un élément supprimé, une image qu'aucun élément ne montre. */
async function sealedBoard(home: ReturnType<typeof space>, tier: CellCipher, images = 1): Promise<number> {
    const elements = [element('texte'), element('efface', { isDeleted: true })];
    const files: DraftFile[] = [];
    for (let i = 0; i < images; i += 1) {
        elements.push(element(`image-${i}`, { type: 'image', text: undefined, fileId: `excalidraw-${i}` }));
        files.push({ id: `excalidraw-${i}`, mimeType: 'image/png', dataURL: PNG });
    }
    const draft = {
        title: 'Plan de table',
        elements,
        appearance: { background: '#fff', theme: null },
        fileCount: files.length,
        preview: PNG,
        async *files() {
            yield* files;
        }
    };
    const { id } = await writeBoard(home.port, draft, () => drawSeal(tier));
    const orphan = await drawSeal(tier);
    const stray = await orphan.codec.sealFile({ id: 'sans-element', mimeType: 'image/png', dataURL: PNG });
    home.boards.get(id)!.files.set('orpheline', { sealed: stray!.sealed });
    return id;
}

describe('porter un tableau scellé', () => {
    it('le rouvre sous sa clé et l’écrit ailleurs sous une clé neuve, que l’ancienne n’ouvre pas', async () => {
        const [tier, elsewhere] = [await tierCipher(), await tierCipher()];
        const [home, arrival] = [space(), space()];
        const boardId = await sealedBoard(home, tier);

        const source = await openSealedBoard(home.port, boardId, (key) => codecFrom(tier, key));
        const progress: number[] = [];
        const copy = await writeBoard(arrival.port, source.draft, () => drawSeal(elsewhere), {
            report: (value) => progress.push(value)
        });
        await source.leave();

        const written = arrival.boards.get(copy.id)!;
        assert.equal(JSON.stringify([...arrival.boards]).includes(SECRET), false);
        assert.equal(written.title, '');
        // Ni l'élément supprimé, ni l'image qu'aucun élément ne montre.
        assert.deepEqual(
            written.elements.map((el) => [el.id, el.type]),
            [
                ['texte', 'sealed'],
                ['image-0', 'sealed']
            ]
        );
        assert.equal(written.files.size, 1);
        assert.deepEqual(progress, [1]);
        // L'image et l'aperçu disent sous quel rang la clé du tableau vient de naître.
        assert.deepEqual(arrival.kids, [KID, KID]);
        assert.equal(home.seats.size, 0);
        assert.equal(arrival.seats.size, 0);

        const reopened = await codecFrom(elsewhere, written.sealed!.key);
        assert.equal(await reopened.openTitle(written.sealed!.title), 'Plan de table');
        assert.equal((await reopened.openElement(written.elements[0]!))?.text, SECRET);
        assert.equal((await reopened.openElement(written.elements[1]!))?.fileId, 'excalidraw-0');
        const [alias, file] = [...written.files][0]!;
        assert.equal((await reopened.openFile({ id: alias, data: file.sealed!, created: 1 }))?.dataURL, PNG);
        assert.equal(written.preview?.dataURL, undefined);
        assert.equal(await reopened.openPreview(written.preview!.sealed!), PNG);

        // La clé de départ n'ouvre rien de la copie, et l'original n'a pas bougé.
        await assert.rejects(codecFrom(tier, written.sealed!.key));
        const original = await codecFrom(tier, home.boards.get(boardId)!.sealed!.key);
        assert.equal(await original.openElement(written.elements[0]!), null);
        assert.equal(home.boards.get(boardId)!.elements.length, 3);
    });

    it('l’écrit en clair là où l’arrivée n’a pas de clés de navigateur', async () => {
        const tier = await tierCipher();
        const [home, arrival] = [space(), space()];
        const boardId = await sealedBoard(home, tier);

        const source = await openSealedBoard(home.port, boardId, (key) => codecFrom(tier, key));
        const copy = await writeBoard(arrival.port, source.draft, null);
        await source.leave();

        const written = arrival.boards.get(copy.id)!;
        assert.equal(written.sealed, null);
        assert.equal(written.title, 'Plan de table');
        assert.equal(written.elements[0]!.text, SECRET);
        assert.deepEqual(written.files.get('excalidraw-0'), { mimeType: 'image/png', dataURL: PNG, sealed: undefined });
        assert.deepEqual(written.preview, { dataURL: PNG, sealed: undefined });
        // Un tableau ordinaire ne demande pas de siège.
        assert.deepEqual(arrival.calls, ['add', 'fileAdd', 'setPreview']);
    });

    it('garde la vignette d’un tableau sans image', async () => {
        const [tier, elsewhere] = [await tierCipher(), await tierCipher()];
        const [home, arrival] = [space(), space()];
        const boardId = await sealedBoard(home, tier, 0);

        const source = await openSealedBoard(home.port, boardId, (key) => codecFrom(tier, key));
        const copy = await writeBoard(arrival.port, source.draft, () => drawSeal(elsewhere));
        await source.leave();

        const written = arrival.boards.get(copy.id)!;
        const reopened = await codecFrom(elsewhere, written.sealed!.key);
        assert.equal(await reopened.openPreview(written.preview!.sealed!), PNG);
        assert.equal(arrival.seats.size, 0);
    });

    it('arrive sans vignette plutôt que pas du tout quand elle est refusée', async () => {
        const [tier, elsewhere] = [await tierCipher(), await tierCipher()];
        const [home, arrival] = [space(), space({ failPreview: true })];
        const boardId = await sealedBoard(home, tier);

        const source = await openSealedBoard(home.port, boardId, (key) => codecFrom(tier, key));
        const copy = await writeBoard(arrival.port, source.draft, () => drawSeal(elsewhere));
        await source.leave();

        const written = arrival.boards.get(copy.id)!;
        assert.equal(written.preview, null);
        assert.equal(written.files.size, 1);
        assert.equal(arrival.seats.size, 0);
    });

    it('n’écrit rien d’un tableau dont un élément ne s’ouvre pas', async () => {
        const tier = await tierCipher();
        const home = space();
        const boardId = await sealedBoard(home, tier);
        const stranger = await drawSeal(tier);
        home.boards.get(boardId)!.elements.push(await stranger.codec.sealElement(element('intrus')));

        await assert.rejects(
            openSealedBoard(home.port, boardId, (key) => codecFrom(tier, key)),
            { code: 'conflict' }
        );
        assert.equal(home.seats.size, 0);
    });

    it('refuse avec les clés d’un autre, et rend son siège', async () => {
        const home = space();
        const boardId = await sealedBoard(home, await tierCipher());
        const other = await tierCipher();
        await assert.rejects(
            openSealedBoard(home.port, boardId, (key) => codecFrom(other, key)),
            { code: 'conflict' }
        );
        assert.equal(home.seats.size, 0);
    });

    it('retire le tableau écrit à moitié quand une image ne passe pas', async () => {
        const [tier, elsewhere] = [await tierCipher(), await tierCipher()];
        const [home, arrival] = [space(), space({ failFileAdd: true })];
        const boardId = await sealedBoard(home, tier);

        const source = await openSealedBoard(home.port, boardId, (key) => codecFrom(tier, key));
        await assert.rejects(
            writeBoard(arrival.port, source.draft, () => drawSeal(elsewhere)),
            { code: 'quota_exceeded' }
        );
        await source.leave();
        assert.equal(arrival.boards.size, 0);
        assert.equal(arrival.seats.size, 0);
        assert.equal(home.boards.size, 1);
    });

    it('s’arrête entre deux images quand on annule, sans rien laisser', async () => {
        const [tier, elsewhere] = [await tierCipher(), await tierCipher()];
        const [home, arrival] = [space(), space()];
        const boardId = await sealedBoard(home, tier, 3);

        const source = await openSealedBoard(home.port, boardId, (key) => codecFrom(tier, key));
        const abort = new AbortController();
        await assert.rejects(
            writeBoard(arrival.port, source.draft, () => drawSeal(elsewhere), {
                signal: abort.signal,
                report: () => abort.abort()
            })
        );
        await source.leave();
        assert.equal(arrival.calls.filter((call) => call === 'fileAdd').length, 1);
        assert.equal(arrival.boards.size, 0);
    });

    it('redemande les images qu’une réponse remet à plus tard', async () => {
        const tier = await tierCipher();
        const [home, arrival] = [space({ filesPerAnswer: 1 }), space()];
        const boardId = await sealedBoard(home, tier, 3);

        const source = await openSealedBoard(home.port, boardId, (key) => codecFrom(tier, key));
        const copy = await writeBoard(arrival.port, source.draft, null);
        await source.leave();
        assert.equal(home.calls.filter((call) => call === 'files').length, 3);
        assert.deepEqual([...arrival.boards.get(copy.id)!.files.keys()].sort(), [
            'excalidraw-0',
            'excalidraw-1',
            'excalidraw-2'
        ]);
    });
});

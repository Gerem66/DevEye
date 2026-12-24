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

import type { SceneElement, SealedFile } from './domain';
import { rekeyBoard, type RekeyPort } from './rekey';
import { sealedBoardCodec, type SealedBoardCodec } from './sealedBoard';

const provider = webCryptoProvider();

async function tierCipher(): Promise<CellCipher> {
    const keys: CellKeys = { current: 1, keys: new Map([[1, await provider.importAesKey(provider.randomBytes(32))]]) };
    return cellCipher(provider, 'whiteboard', keys);
}

let aliases = 0;
const alias = (): string => `alias-${++aliases}`;
const codecFrom = async (tier: CellCipher, key: string): Promise<SealedBoardCodec> =>
    sealedBoardCodec(await openItemKey(provider, tier, 'boardKey', key), alias);

async function drawSeal(tier: CellCipher): Promise<{ key: string; codec: SealedBoardCodec }> {
    const { cell, cipher } = await newItemKey(provider, tier, 'boardKey');
    return { key: cell, codec: sealedBoardCodec(cipher, alias) };
}

const PNG =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const SECRET = 'Ce que le serveur ne lit pas';

const element = (id: string, over: Partial<SceneElement> = {}): SceneElement => ({
    id,
    type: 'text',
    version: 3,
    versionNonce: 7,
    isDeleted: false,
    index: 'a0',
    updated: 1_700_000_000_000,
    text: SECRET,
    ...over
});

const image = (id: string, fileId: string, over: Partial<SceneElement> = {}): SceneElement =>
    element(id, { type: 'image', text: undefined, fileId, ...over });

interface Stored {
    key: string;
    title: string;
    preview: string | null;
    elements: SceneElement[];
    files: Map<string, string>;
}

/** Le tableau tel que le serveur le tient, et ce que le renouvellement lui envoie. */
function server(stored: Stored, opts: { state?: 'fresh' | 'busy'; filesPerAnswer?: number } = {}) {
    const staged = new Map<string, string>();
    const calls: string[] = [];
    const asked: string[] = [];
    let committed: Parameters<RekeyPort['commit']>[0] | null = null;
    const port: RekeyPort = {
        async begin() {
            calls.push('begin');
            if (opts.state === 'fresh') return { state: 'fresh' };
            if (opts.state === 'busy') return { state: 'busy', until: 1_234 };
            return {
                state: 'open',
                key: stored.key,
                title: stored.title,
                preview: stored.preview,
                elements: stored.elements,
                fileIds: [...stored.files.keys()]
            };
        },
        async files(fileIds) {
            calls.push('files');
            asked.push(...fileIds);
            const served = fileIds.slice(0, opts.filesPerAnswer ?? fileIds.length);
            const sealed: SealedFile[] = [];
            for (const id of served) {
                const data = stored.files.get(id);
                if (data !== undefined) sealed.push({ id, data, created: 1 });
            }
            return { files: [], sealed, missing: [], more: fileIds.slice(served.length) };
        },
        async file(sent) {
            calls.push('file');
            staged.set(sent.fileId, sent.sealed);
        },
        async commit(input) {
            calls.push('commit');
            committed = input;
            return { kid: 2 };
        }
    };
    return { port, staged, calls, asked, committed: () => committed };
}

/** Un tableau scellé sous une clé tirée de `tier` : `files` dit quelles images le serveur garde. */
async function board(
    tier: CellCipher,
    elements: SceneElement[],
    files: string[]
): Promise<{ stored: Stored; codec: SealedBoardCodec }> {
    const { key, codec } = await drawSeal(tier);
    const stored: Stored = {
        key,
        title: await codec.sealTitle('Plan de table'),
        preview: await codec.sealPreview(PNG),
        elements: await Promise.all(elements.map((el) => codec.sealElement(el))),
        files: new Map()
    };
    for (const id of files) {
        const sealed = await codec.sealFile({ id, mimeType: 'image/png', dataURL: PNG });
        stored.files.set(sealed!.fileId, sealed!.sealed);
    }
    return { stored, codec };
}

const CLEAR = ['id', 'type', 'version', 'versionNonce', 'isDeleted', 'index', 'updated'] as const;
const clear = (el: SceneElement): unknown[] => CLEAR.map((field) => el[field]);

describe('renouveler la clé d’un tableau scellé', () => {
    it('rescelle les éléments, l’image montrée, le titre et l’aperçu sous une clé que l’ancienne n’ouvre pas', async () => {
        const tier = await tierCipher();
        const { stored, codec: old } = await board(
            tier,
            [
                element('texte'),
                element('efface', { isDeleted: true, index: 'a1' }),
                image('image', 'excalidraw-1', { index: 'a2' }),
                image('image-effacee', 'excalidraw-2', { isDeleted: true, index: 'a3' }),
                image('image-en-route', 'excalidraw-3', { index: 'a4' })
            ],
            ['excalidraw-1', 'excalidraw-2', 'sans-element']
        );
        const before = stored.elements.map((el) => ({ ...el }));
        const home = server(stored);

        const outcome = await rekeyBoard(
            home.port,
            (cell) => codecFrom(tier, cell),
            () => drawSeal(tier)
        );

        assert.equal(outcome.state, 'done');
        if (outcome.state !== 'done') return;
        assert.equal(outcome.kid, 2);
        const sent = home.committed()!;
        assert.equal(sent.key, outcome.key);
        assert.notEqual(sent.key, stored.key);
        assert.equal(JSON.stringify([sent, [...home.staged]]).includes(SECRET), false);

        // Les mêmes éléments, un pour un et dans l'ordre : le serveur n'en voit changer que l'enveloppe.
        assert.deepEqual(sent.elements.map(clear), before.map(clear));
        const next = await codecFrom(tier, sent.key);
        const reopened = await Promise.all(sent.elements.map((el) => next.openElement(el)));
        assert.equal(reopened[0]?.text, SECRET);
        assert.equal(reopened[1]?.isDeleted, true);
        assert.equal(reopened[2]?.fileId, 'excalidraw-1');
        assert.equal(await next.openTitle(sent.title), 'Plan de table');
        assert.equal(await next.openPreview(sent.preview!), PNG);

        // L'image que le dessin montre repart sous un pseudonyme neuf : ni celle d'un élément supprimé, ni
        // l'orpheline, ni celle que le serveur n'a jamais reçue, qu'il n'est pas même la peine de demander.
        assert.deepEqual(home.asked, [before[2]!.fileId]);
        assert.equal(home.staged.size, 1);
        const [stagedAs, data] = [...home.staged][0]!;
        assert.equal(sent.elements[2]!.fileId, stagedAs);
        assert.equal(stored.files.has(stagedAs), false);
        assert.equal((await next.openFile({ id: stagedAs, data, created: 1 }))?.dataURL, PNG);

        // L'ancienne clé n'ouvre plus rien de ce qui est posé.
        for (const el of sent.elements) assert.equal(await old.openElement(el), null);
        assert.equal(await old.openTitle(sent.title), null);
        assert.equal(await old.openPreview(sent.preview!), null);
        assert.equal(await old.openFile({ id: stagedAs, data, created: 1 }), null);

        // Le codec rendu est celui de la clé posée : il connaît le pseudonyme neuf de l'image.
        assert.equal(outcome.codec.aliasOf('excalidraw-1'), stagedAs);
        assert.equal((await outcome.codec.openElement(sent.elements[0]!))?.text, SECRET);
        assert.deepEqual(home.calls, ['begin', 'files', 'file', 'commit']);
    });

    it('ne tire aucune clé quand il n’y a rien à renouveler, ni quand un autre navigateur s’en occupe', async () => {
        const tier = await tierCipher();
        const { stored } = await board(tier, [element('texte')], []);
        const never = (): never => assert.fail('aucune clé ne devait être ouverte ni tirée');

        const fresh = server(stored, { state: 'fresh' });
        assert.deepEqual(await rekeyBoard(fresh.port, never, never), { state: 'fresh' });
        const busy = server(stored, { state: 'busy' });
        assert.deepEqual(await rekeyBoard(busy.port, never, never), { state: 'busy', until: 1_234 });
        assert.deepEqual([...fresh.calls, ...busy.calls], ['begin', 'begin']);
    });

    it('ne pose rien quand les clés du navigateur n’ouvrent pas celle du tableau', async () => {
        const [tier, other] = [await tierCipher(), await tierCipher()];
        const { stored } = await board(tier, [element('texte'), image('image', 'excalidraw-1')], ['excalidraw-1']);
        const home = server(stored);

        await assert.rejects(
            rekeyBoard(
                home.port,
                (cell) => codecFrom(other, cell),
                () => drawSeal(other)
            )
        );
        assert.deepEqual(home.calls, ['begin']);
    });

    it('garde telle quelle une enveloppe que l’ancienne clé n’ouvre pas', async () => {
        const tier = await tierCipher();
        const { stored } = await board(tier, [element('texte')], []);
        const stranger = await drawSeal(tier);
        const foreign = await stranger.codec.sealElement(image('etrangere', 'excalidraw-9', { index: 'a5' }));
        stored.elements.push(foreign);
        const home = server(stored);

        const outcome = await rekeyBoard(
            home.port,
            (cell) => codecFrom(tier, cell),
            () => drawSeal(tier)
        );

        assert.equal(outcome.state, 'done');
        const sent = home.committed()!;
        assert.equal(sent.elements.length, 2);
        assert.deepEqual(sent.elements[1], foreign);
        assert.notEqual(sent.elements[0]!.sealed, stored.elements[0]!.sealed);
        assert.equal(home.staged.size, 0);
    });

    it('n’envoie qu’une fois l’image que deux onglets ont rangée sous deux pseudonymes', async () => {
        const tier = await tierCipher();
        const { key, codec: first } = await drawSeal(tier);
        const second = await codecFrom(tier, key);
        const stored: Stored = {
            key,
            title: await first.sealTitle('Deux onglets'),
            preview: null,
            elements: [
                await first.sealElement(image('ici', 'excalidraw-1')),
                await second.sealElement(image('la', 'excalidraw-1', { index: 'a1' }))
            ],
            files: new Map()
        };
        for (const codec of [first, second]) {
            const sealed = await codec.sealFile({ id: 'excalidraw-1', mimeType: 'image/png', dataURL: PNG });
            stored.files.set(sealed!.fileId, sealed!.sealed);
        }
        assert.equal(stored.files.size, 2);
        const home = server(stored);

        const outcome = await rekeyBoard(
            home.port,
            (cell) => codecFrom(tier, cell),
            () => drawSeal(tier)
        );

        assert.equal(outcome.state, 'done');
        const sent = home.committed()!;
        assert.equal(home.calls.filter((call) => call === 'file').length, 1);
        assert.equal(home.staged.size, 1);
        assert.equal(sent.elements[0]!.fileId, sent.elements[1]!.fileId);
        assert.equal(home.staged.has(sent.elements[0]!.fileId as string), true);
        assert.equal('preview' in sent, false);
    });

    it('lit les images par lots, et s’arrête devant un serveur qui n’en rend aucune', async () => {
        const tier = await tierCipher();
        const drawn = [0, 1, 2].map((i) => image(`image-${i}`, `excalidraw-${i}`, { index: `a${i}` }));
        const { stored } = await board(
            tier,
            drawn,
            drawn.map((el) => el.fileId as string)
        );

        const slow = server(stored, { filesPerAnswer: 1 });
        await rekeyBoard(
            slow.port,
            (cell) => codecFrom(tier, cell),
            () => drawSeal(tier)
        );
        assert.equal(slow.staged.size, 3);
        assert.equal(slow.calls.filter((call) => call === 'files').length, 3);

        const mute = server(stored, { filesPerAnswer: 0 });
        const outcome = await rekeyBoard(
            mute.port,
            (cell) => codecFrom(tier, cell),
            () => drawSeal(tier)
        );
        assert.equal(outcome.state, 'done');
        assert.equal(mute.staged.size, 0);
        assert.equal(mute.calls.filter((call) => call === 'files').length, 1);
    });

    it('pose un titre vide et aucun aperçu quand l’ancienne clé n’ouvre ni l’un ni l’autre', async () => {
        const tier = await tierCipher();
        const { stored } = await board(tier, [element('texte')], []);
        const stranger = await drawSeal(tier);
        stored.title = await stranger.codec.sealTitle('Illisible');
        stored.preview = await stranger.codec.sealPreview(PNG);
        const home = server(stored);

        await rekeyBoard(
            home.port,
            (cell) => codecFrom(tier, cell),
            () => drawSeal(tier)
        );

        const sent = home.committed()!;
        const next = await codecFrom(tier, sent.key);
        assert.equal(await next.openTitle(sent.title), '');
        assert.equal('preview' in sent, false);
    });
});

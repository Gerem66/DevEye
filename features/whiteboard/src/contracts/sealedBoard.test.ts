import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { cellCipher, newItemKey, webCryptoProvider, type CellKeys, type ItemCipher } from '@deveye/types/crypto';

import { sealedElementSchema, type SceneElement } from './domain';
import { sealedBoardCodec, type SealedBoardCodec } from './sealedBoard';

const provider = webCryptoProvider();

async function boardCipher(): Promise<ItemCipher> {
    const keys: CellKeys = { current: 1, keys: new Map([[1, await provider.importAesKey(provider.randomBytes(32))]]) };
    return (await newItemKey(provider, cellCipher(provider, 'whiteboard', keys), 'boardKey')).cipher;
}

/** Un onglet : ses pseudonymes d'image lui sont propres tant qu'il n'a pas lu ceux des autres. */
function tab(cipher: ItemCipher, prefix = 'alias'): SealedBoardCodec {
    let n = 0;
    return sealedBoardCodec(cipher, () => `${prefix}-${++n}`);
}

const boardCodec = async (): Promise<SealedBoardCodec> => tab(await boardCipher());

const text = (over: Partial<SceneElement> = {}): SceneElement => ({
    id: 'el-1',
    type: 'text',
    version: 3,
    versionNonce: 77,
    isDeleted: false,
    index: 'a0',
    updated: 1_700_000_000_000,
    text: 'Ce que le serveur ne lit pas',
    ...over
});

const PNG =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

describe('codec d’un tableau scellé', () => {
    it('scelle un élément dans une enveloppe stricte, et le rouvre tel quel', async () => {
        const codec = await boardCodec();
        const el = text();
        const envelope = await codec.sealElement(el);
        assert.equal(sealedElementSchema.safeParse(envelope).success, true);
        assert.equal(JSON.stringify(envelope).includes('serveur'), false);
        assert.deepEqual(
            [
                envelope.id,
                envelope.version,
                envelope.versionNonce,
                envelope.isDeleted,
                envelope.index,
                envelope.updated
            ],
            [el.id, el.version, el.versionNonce, el.isDeleted, el.index, el.updated]
        );
        assert.deepEqual(await codec.openElement(envelope), el);
    });

    it('compresse un long trait, qui tient alors dans la borne d’un élément', async () => {
        const codec = await boardCodec();
        const points = Array.from({ length: 20_000 }, (_, i) => [i, i * 2]);
        const el = text({ id: 'trait', type: 'freedraw', points });
        const envelope = await codec.sealElement(el);
        assert.ok(envelope.sealed.length < JSON.stringify(el).length / 2);
        assert.deepEqual(await codec.openElement(envelope), el);
    });

    it('refuse une enveloppe dont un champ en clair n’est pas celui de l’élément scellé', async () => {
        const codec = await boardCodec();
        const envelope = await codec.sealElement(text());
        for (const forged of [
            { version: 4 },
            { versionNonce: 1 },
            { isDeleted: true },
            { index: 'a1' },
            { updated: 1 },
            { fileId: 'alias-9' }
        ]) {
            assert.equal(await codec.openElement({ ...envelope, ...forged }), null, JSON.stringify(forged));
        }
        // Le blob d'un autre élément, posé sous cet identifiant.
        const other = await codec.sealElement(text({ id: 'el-2' }));
        assert.equal(await codec.openElement({ ...envelope, sealed: other.sealed }), null);
        // Et un élément en clair n'est pas une enveloppe.
        assert.equal(await codec.openElement(text()), null);
    });

    it('n’ouvre pas l’élément d’un autre tableau', async () => {
        const envelope = await (await boardCodec()).sealElement(text());
        assert.equal(await (await boardCodec()).openElement(envelope), null);
    });

    it('ne montre au serveur qu’un pseudonyme de l’image, le même pour la même image', async () => {
        const cipher = await boardCipher();
        const codec = tab(cipher);
        const fileId = 'a'.repeat(40);
        const image = text({ id: 'img-1', type: 'image', fileId, text: undefined });
        const first = await codec.sealElement(image);
        const second = await codec.sealElement({ ...image, id: 'img-2' });
        assert.equal(first.fileId, 'alias-1');
        assert.equal(second.fileId, 'alias-1');
        assert.equal(JSON.stringify(first).includes(fileId), false);
        assert.equal((await codec.openElement(first))?.fileId, fileId);

        // Un autre onglet apprend le pseudonyme en ouvrant l'enveloppe, et le reprend pour la même image.
        const other = tab(cipher, 'autre');
        assert.equal((await other.openElement(first))?.fileId, fileId);
        assert.equal(other.aliasOf(fileId), 'alias-1');
        assert.equal((await other.sealElement({ ...image, id: 'img-3' })).fileId, 'alias-1');
    });

    it('scelle une image sous son pseudonyme, et ne la rend qu’à l’élément qui l’attend', async () => {
        const codec = await boardCodec();
        const fileId = 'b'.repeat(40);
        const sealed = await codec.sealFile({ id: fileId, mimeType: 'image/png', dataURL: PNG });
        assert.ok(sealed !== null);
        assert.equal(sealed.fileId, codec.aliasOf(fileId));
        assert.equal(sealed.sealed.includes('iVBOR'), false);
        assert.deepEqual(await codec.openFile({ id: sealed.fileId, data: sealed.sealed, created: 5 }), {
            id: fileId,
            mimeType: 'image/png',
            dataURL: PNG,
            created: 5
        });
        // Rangée sous le pseudonyme d'une autre image, elle ne s'ouvre pas.
        const other = codec.aliasOf('c'.repeat(40));
        assert.equal(await codec.openFile({ id: other, data: sealed.sealed, created: 5 }), null);
        assert.equal(await codec.sealFile({ id: fileId, mimeType: 'image/png', dataURL: 'pas une image' }), null);
    });

    it('scelle le titre et l’aperçu, et ne rend pour aperçu qu’une image', async () => {
        const codec = await boardCodec();
        const title = await codec.sealTitle('Plan de table');
        assert.equal(await codec.openTitle(title), 'Plan de table');
        assert.equal(await codec.openPreview(title), null);
        const preview = await codec.sealPreview(PNG);
        assert.equal(await codec.openPreview(preview), PNG);
        assert.equal(await codec.openTitle(preview), null);
        assert.equal(await codec.openPreview(await codec.sealPreview('javascript:alert(1)')), null);
        assert.equal(await (await boardCodec()).openTitle(title), null);
    });

    it('scelle une trame des curseurs pour la connexion qui l’émet, et pour elle seule', async () => {
        const cipher = await boardCipher();
        const [mine, theirs] = [tab(cipher), tab(cipher, 'autre')];
        const frame = '{"x":12,"y":-4,"kind":"text"}';
        const sealed = await mine.sealLive(frame, 'conn-a');
        assert.equal(sealed.includes('"'), false);
        assert.equal(await theirs.openLive(sealed, 'conn-a'), frame);
        // Prêtée à une autre connexion, ou lue sous la clé d'un autre tableau, elle ne s'ouvre pas.
        assert.equal(await theirs.openLive(sealed, 'conn-b'), null);
        assert.equal(await (await boardCodec()).openLive(sealed, 'conn-a'), null);
        // Ni un titre ni du bruit ne passent pour une trame, ni une trame pour un titre.
        assert.equal(await theirs.openLive(await mine.sealTitle('Plan'), 'conn-a'), null);
        assert.equal(await theirs.openTitle(sealed), null);
        assert.equal(await theirs.openLive('du bruit', 'conn-a'), null);
    });
});

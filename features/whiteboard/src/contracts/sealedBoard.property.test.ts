import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { cellCipher, newItemKey, webCryptoProvider, type CellKeys } from '@deveye/types/crypto';
import fc from 'fast-check';

import type { SceneElement } from './domain';
import { sealedBoardCodec, type SealedBoardCodec } from './sealedBoard';

/**
 * Une enveloppe arrive du serveur, qui l'a reçue d'un navigateur que rien
 * n'oblige à être le nôtre. Le codec ne rend un élément que si la clé du
 * tableau l'authentifie ET si ce que l'enveloppe dit en clair est ce qu'elle
 * scelle : tout le reste vaut `null`, sans jamais lever.
 */

const provider = webCryptoProvider();
let codec: SealedBoardCodec;

before(async () => {
    const keys: CellKeys = { current: 1, keys: new Map([[1, await provider.importAesKey(provider.randomBytes(32))]]) };
    const { cipher } = await newItemKey(provider, cellCipher(provider, 'whiteboard', keys), 'boardKey');
    let n = 0;
    codec = sealedBoardCodec(cipher, () => `alias-${++n}`);
});

const FILE_IDS = ['a'.repeat(40), 'nanoid_1-x'];

/** Un élément comme Excalidraw en produit : les champs que la fusion lit, et du contenu libre autour. */
const element = fc
    .tuple(
        fc.record(
            {
                id: fc.string({ minLength: 1, maxLength: 64 }),
                type: fc.constantFrom('text', 'rectangle', 'freedraw', 'image'),
                version: fc.integer({ min: 1 }),
                versionNonce: fc.integer(),
                isDeleted: fc.boolean(),
                index: fc.option(fc.string({ maxLength: 32 }), { nil: null }),
                updated: fc.integer({ min: 0 }),
                fileId: fc.option(fc.constantFrom(...FILE_IDS), { nil: null })
            },
            { requiredKeys: ['id', 'type', 'version', 'versionNonce', 'isDeleted', 'updated'] }
        ),
        fc.dictionary(
            fc.constantFrom('text', 'points', 'x', 'y', 'strokeColor', 'groupIds', 'customData'),
            fc.jsonValue({ maxDepth: 2 }),
            { maxKeys: 5 }
        )
    )
    .map(([core, rest]) => ({ ...rest, ...core }) as SceneElement);

const CLEAR_FIELDS = ['id', 'version', 'versionNonce', 'isDeleted', 'index', 'updated', 'fileId'] as const;

describe('codec d’un tableau scellé, propriétés', () => {
    it('ce qu’il scelle se rouvre à l’identique, et l’enveloppe ne porte rien du contenu en clair', async () => {
        await fc.assert(
            fc.asyncProperty(element, async (el) => {
                const envelope = await codec.sealElement(el);
                assert.deepEqual(
                    Object.keys(envelope).filter((key) => !['type', 'sealed', ...CLEAR_FIELDS].includes(key)),
                    []
                );
                if (typeof el.fileId === 'string') assert.notEqual(envelope.fileId, el.fileId);
                assert.deepEqual(await codec.openElement(envelope), JSON.parse(JSON.stringify(el)));
            })
        );
    });

    it('un champ en clair changé, quel qu’il soit, fait refuser l’enveloppe', async () => {
        await fc.assert(
            fc.asyncProperty(
                element,
                fc.constantFrom(...CLEAR_FIELDS),
                fc.oneof(fc.integer(), fc.string({ maxLength: 12 }), fc.boolean(), fc.constant(null)),
                async (el, field, value) => {
                    const envelope = await codec.sealElement(el);
                    const before = (envelope as Record<string, unknown>)[field] ?? null;
                    fc.pre(value !== before);
                    assert.equal(await codec.openElement({ ...envelope, [field]: value } as SceneElement), null);
                }
            )
        );
    });

    it('du bruit n’ouvre rien et ne lève jamais', async () => {
        await fc.assert(
            fc.asyncProperty(
                element,
                fc.dictionary(fc.string({ maxLength: 10 }), fc.anything(), { maxKeys: 4 }),
                async (el, noise) => {
                    const envelope = await codec.sealElement(el);
                    const noisy = { ...envelope, ...noise } as SceneElement;
                    const kept = Object.entries(noise).every(
                        ([key, value]) => key in envelope && (envelope as Record<string, unknown>)[key] === value
                    );
                    const opened = await codec.openElement(noisy);
                    if (!kept) assert.equal(opened, null);
                }
            )
        );
        await fc.assert(
            fc.asyncProperty(fc.anything(), async (junk) => {
                assert.equal(await codec.openElement(junk as SceneElement), null);
            })
        );
    });

    it('un titre, un aperçu ou une image qui ne viennent pas de cette clé ne s’ouvrent pas, sans lever', async () => {
        await fc.assert(
            fc.asyncProperty(
                fc.string({ maxLength: 200 }),
                fc.constantFrom('I1.', 'S1.1.', ''),
                async (junk, prefix) => {
                    assert.equal(await codec.openTitle(prefix + junk), null);
                    assert.equal(await codec.openPreview(prefix + junk), null);
                    assert.equal(await codec.openFile({ id: 'alias-1', data: junk, created: 0 }), null);
                }
            )
        );
    });
});

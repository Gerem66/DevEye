import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { cellCipher, newItemKey, webCryptoProvider, type CellCipher, type CellKeys } from '@deveye/types/crypto';
import fc from 'fast-check';

import type { SceneElement } from './domain';
import { rekeyBoard, type RekeyPort } from './rekey';
import { sealedBoardCodec, type SealedBoardCodec } from './sealedBoard';

/**
 * La scène à resceller arrive du serveur, qui l'a reçue de navigateurs que
 * rien n'oblige à être le nôtre. Le serveur ne pose la clé neuve que si chaque
 * enveloppe rendue dit en clair ce que disait celle qu'elle remplace : quoi
 * qu'il arrive dans la scène, le renouvellement rend autant d'enveloppes, dans
 * l'ordre, sans en inventer ni en perdre, et ne lève pas.
 */

const provider = webCryptoProvider();
let tier: CellCipher;
let n = 0;
const alias = (): string => `alias-${++n}`;

async function drawSeal(): Promise<{ key: string; codec: SealedBoardCodec }> {
    const { cell, cipher } = await newItemKey(provider, tier, 'boardKey');
    return { key: cell, codec: sealedBoardCodec(cipher, alias) };
}

before(async () => {
    const keys: CellKeys = { current: 1, keys: new Map([[1, await provider.importAesKey(provider.randomBytes(32))]]) };
    tier = cellCipher(provider, 'whiteboard', keys);
});

const core = fc.record(
    {
        type: fc.constantFrom('text', 'rectangle', 'image'),
        version: fc.integer({ min: 1 }),
        versionNonce: fc.integer(),
        isDeleted: fc.boolean(),
        index: fc.option(fc.string({ maxLength: 16 }), { nil: null }),
        updated: fc.integer({ min: 0 }),
        fileId: fc.option(fc.constantFrom('a'.repeat(40), 'nanoid_1-x'), { nil: null }),
        text: fc.string({ maxLength: 40 })
    },
    { requiredKeys: ['type', 'version', 'versionNonce', 'isDeleted', 'updated'] }
);

/** `mine` : scellé sous la clé du tableau. Sinon sous une autre, ou du bruit que rien n'a scellé. */
const scene = fc.array(fc.tuple(core, fc.constantFrom('mine', 'foreign', 'noise')), { maxLength: 12, size: 'max' });

/** Ce que le serveur compare entre une enveloppe et celle qu'elle remplace. */
const told = (el: SceneElement): unknown[] => [
    el.id,
    el.version,
    el.versionNonce,
    el.isDeleted,
    el.index ?? null,
    el.updated,
    el.fileId == null
];

describe('renouvellement de la clé d’un tableau scellé, propriétés', () => {
    it('rend chaque enveloppe à sa place, avec ce qu’elle disait en clair, quoi que la scène contienne', async () => {
        await fc.assert(
            fc.asyncProperty(scene, async (drawn) => {
                const [current, stranger] = [await drawSeal(), await drawSeal()];
                const envelopes: SceneElement[] = [];
                for (const [i, [fields, kind]] of drawn.entries()) {
                    const el = { ...fields, id: `el-${i}` } as SceneElement;
                    if (kind === 'noise') envelopes.push(el);
                    else envelopes.push(await (kind === 'mine' ? current : stranger).codec.sealElement(el));
                }
                let committed: SceneElement[] | null = null;
                const port: RekeyPort = {
                    begin: async () => ({
                        state: 'open',
                        key: current.key,
                        title: 'pas une enveloppe',
                        preview: 'pas une enveloppe',
                        elements: envelopes,
                        fileIds: envelopes.flatMap((el) => (typeof el.fileId === 'string' ? [el.fileId] : []))
                    }),
                    files: async (fileIds) => ({ files: [], sealed: [], missing: fileIds, more: [] }),
                    file: async () => undefined,
                    commit: async (input) => {
                        committed = input.elements;
                        return { kid: 2 };
                    }
                };

                const outcome = await rekeyBoard(port, async () => current.codec, drawSeal);

                assert.equal(outcome.state, 'done');
                assert.ok(committed !== null);
                const sent = committed as SceneElement[];
                assert.deepEqual(sent.map(told), envelopes.map(told));
                for (const [i, [, kind]] of drawn.entries()) {
                    // Ce que la clé du tableau ouvrait ne reste jamais sous elle ; le reste ne bouge pas.
                    if (kind === 'mine') assert.equal(await current.codec.openElement(sent[i]!), null);
                    else assert.deepEqual(sent[i], envelopes[i]);
                }
            })
        );
    });
});

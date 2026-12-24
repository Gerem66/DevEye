import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import {
    liveCursorKindSchema,
    liveCursorSchema,
    liveSayTextSchema,
    SAY_MAX_LENGTH,
    SAY_MAX_LINES
} from '@deveye/types';
import { cellCipher, newItemKey, webCryptoProvider, type CellKeys } from '@deveye/types/crypto';
import fc from 'fast-check';

import { openCursor, openSay, sealCursor, sealSay, type LiveCursorCodec } from './sealedFrames';

/**
 * Une trame scellée arrive du serveur, qui la tient d'un navigateur que rien
 * n'oblige à être le nôtre : même sous la bonne clé, son clair est une entrée
 * écrite par quelqu'un d'autre. Elle se lit en position ou en texte de bulle
 * valides, ou en rien, sans jamais lever.
 */

const provider = webCryptoProvider();
let codec: LiveCursorCodec;

before(async () => {
    const keys: CellKeys = { current: 1, keys: new Map([[1, await provider.importAesKey(provider.randomBytes(32))]]) };
    const { cipher } = await newItemKey(provider, cellCipher(provider, 'whiteboard', keys), 'boardKey');
    codec = {
        seal: (plain) => cipher.seal(plain, 'live', 'conn-a'),
        open: (sealed, connId) => cipher.tryOpen(sealed, 'live', connId)
    };
});

const coordinate = fc.double({ min: -1_000_000, max: 1_000_000, noNaN: true });
const cursor = fc.record({ x: coordinate, y: coordinate, kind: fc.constantFrom(...liveCursorKindSchema.options) });
const sayText = fc
    .string({ unit: 'binary', maxLength: SAY_MAX_LENGTH })
    .filter((text) => text.length <= SAY_MAX_LENGTH && text.split('\n').length <= SAY_MAX_LINES);

/** Ce qu'un pair qui a la clé peut avoir scellé : du bien formé abîmé, ou n'importe quoi. */
const hostile = fc.oneof(
    fc.string({ unit: 'binary', maxLength: 400 }),
    fc.json({ maxDepth: 3 }),
    cursor.chain((good) =>
        fc
            .record(
                { x: fc.anything(), y: fc.anything(), kind: fc.anything(), extra: fc.anything() },
                { requiredKeys: [] }
            )
            .map((bad) => JSON.stringify({ ...good, ...bad }) ?? '')
    )
);

describe('les trames d’un canal scellé, sur des entrées tirées au hasard', () => {
    it('une position scellée se relit, à taille constante', async () => {
        const size = (await sealCursor(codec, { x: 0, y: 0, kind: 'default' })).length;
        await fc.assert(
            fc.asyncProperty(cursor, async (drawn) => {
                const sealed = await sealCursor(codec, drawn);
                assert.equal(sealed.length, size);
                // `-0` s'écrit `0` : la position est la même.
                assert.deepEqual(
                    await openCursor(codec, sealed, 'conn-a'),
                    liveCursorSchema.parse(JSON.parse(JSON.stringify(drawn)))
                );
            })
        );
    });

    it('le texte d’une bulle se relit, à taille constante', async () => {
        const size = (await sealSay(codec, 'a')).length;
        await fc.assert(
            fc.asyncProperty(sayText, async (text) => {
                const sealed = await sealSay(codec, text);
                assert.equal(sealed.length, size);
                assert.equal(await openSay(codec, sealed, 'conn-a'), text);
            })
        );
    });

    it('un clair quelconque se lit en position valide, en texte valide, ou en rien', async () => {
        await fc.assert(
            fc.asyncProperty(hostile, async (plain) => {
                const peer: LiveCursorCodec = { seal: codec.seal, open: async () => plain };
                const point = await openCursor(peer, 'x', 'conn-a');
                assert.ok(point === null || liveCursorSchema.safeParse(point).success);
                const text = await openSay(peer, 'x', 'conn-a');
                assert.ok(text === null || liveSayTextSchema.safeParse(text).success);
            })
        );
    });

    it('un bloc quelconque ne s’ouvre pas, sans lever', async () => {
        await fc.assert(
            fc.asyncProperty(fc.string({ unit: 'binary', maxLength: 600 }), async (blob) => {
                assert.equal(await openCursor(codec, blob, 'conn-a'), null);
                assert.equal(await openSay(codec, blob, 'conn-a'), null);
            })
        );
    });
});

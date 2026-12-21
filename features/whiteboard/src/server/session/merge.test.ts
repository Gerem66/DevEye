import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { SceneElement } from '../../contracts/domain';
import { assertFits, ordered, pruneTombstones, sizeOf, wins } from './merge';

type Make = (id: string, over?: Partial<SceneElement>) => SceneElement;

const clear: Make = (id, over = {}) => ({
    id,
    type: 'rectangle',
    version: 1,
    versionNonce: 10,
    isDeleted: false,
    index: 'a0',
    updated: 0,
    ...over
});

const SEALED = `I1.${'A'.repeat(40)}`;

/** Ce qu'un tableau scellé garde d'un élément : la fusion n'y lit rien de plus que dans un élément ordinaire. */
const envelope: Make = (id, over = {}) => ({ ...clear(id, over), type: 'sealed', sealed: SEALED });

const kinds: [string, Make][] = [
    ['éléments ordinaires', clear],
    ['enveloppes scellées', envelope]
];

for (const [kind, el] of kinds) {
    describe(`wins (${kind})`, () => {
        it('la version la plus haute l’emporte, à égalité le plus petit nonce', () => {
            assert.equal(wins(el('a', { version: 2 }), el('a', { version: 1 })), true);
            assert.equal(wins(el('a', { version: 1 }), el('a', { version: 2 })), false);
            assert.equal(wins(el('a', { versionNonce: 5 }), el('a', { versionNonce: 9 })), true);
            assert.equal(wins(el('a', { versionNonce: 9 }), el('a', { versionNonce: 5 })), false);
            assert.equal(wins(el('a'), undefined), true);
        });

        it('le même élément ne change rien', () => {
            assert.equal(wins(el('a'), el('a')), false);
        });
    });

    describe(`ordered (${kind})`, () => {
        it('trie par indice, ceux sans indice après, dans l’ordre d’arrivée', () => {
            const list = ordered([
                el('c', { index: null }),
                el('b', { index: 'a2' }),
                el('a', { index: 'a1' }),
                el('d', { index: null })
            ]);
            assert.deepEqual(
                list.map((e) => e.id),
                ['a', 'b', 'c', 'd']
            );
        });
    });

    describe(`pruneTombstones (${kind})`, () => {
        it('retire les supprimés de plus d’un jour et rend leurs octets', () => {
            const now = 10 * 86_400_000;
            const old = el('old', { isDeleted: true, updated: now - 2 * 86_400_000 });
            const recent = el('recent', { isDeleted: true, updated: now - 1000 });
            const live = el('live', { updated: 0 });
            const elements = new Map([old, recent, live].map((e) => [e.id, e]));
            const sizes = new Map([old, recent, live].map((e) => [e.id, sizeOf(e)]));
            const freed = pruneTombstones(elements, sizes, now);
            assert.equal(freed, sizeOf(old));
            assert.deepEqual([...elements.keys()], ['recent', 'live']);
            assert.equal(sizes.has('old'), false);
        });
    });
}

describe('assertFits', () => {
    const refused = { code: 'validation' };

    it('un tableau ordinaire reçoit tout sauf une enveloppe', () => {
        assertFits([clear('a'), clear('b', { type: 'image', fileId: 'f1' })], false);
        assert.throws(() => assertFits([clear('a'), envelope('b')], false), refused);
    });

    it('un tableau scellé ne reçoit que des enveloppes', () => {
        assertFits([envelope('a'), envelope('b', { fileId: 'f1' }), envelope('c', { index: null })], true);
        assert.throws(() => assertFits([envelope('a'), clear('b')], true), refused);
    });

    it('une enveloppe ne porte aucun autre champ en clair, et son contenu a la forme d’un scellé', () => {
        assert.throws(() => assertFits([envelope('a', { text: 'en clair' })], true), refused);
        assert.throws(() => assertFits([envelope('a', { x: 12 })], true), refused);
        for (const sealed of ['', 'en clair', `S1.1.${'A'.repeat(40)}`, 'I1.court']) {
            assert.throws(() => assertFits([{ ...envelope('a'), sealed }], true), refused, sealed);
        }
    });
});

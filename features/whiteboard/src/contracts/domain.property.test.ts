import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isItemSealed } from '@deveye/types/crypto';
import fc from 'fast-check';

import { fitsBoard, type SceneElement } from './domain';

/**
 * Un élément arrive d'un navigateur que rien n'oblige à être le nôtre. Sur un
 * tableau scellé, ce qui passe la garde ne porte que les champs de l'enveloppe :
 * tout champ de plus serait du clair que le serveur garderait.
 */

const ENVELOPE_KEYS = ['id', 'type', 'version', 'versionNonce', 'isDeleted', 'index', 'updated', 'fileId', 'sealed'];

const sealed = fc
    .array(fc.constantFrom(...'ABCxyz019_-'), { minLength: 38, maxLength: 120 })
    .map((chars) => `I1.${chars.join('')}`);

const envelope = fc.record(
    {
        id: fc.string({ minLength: 1, maxLength: 64 }),
        type: fc.constant('sealed'),
        version: fc.integer({ min: 1 }),
        versionNonce: fc.integer(),
        isDeleted: fc.boolean(),
        index: fc.option(fc.string({ maxLength: 32 }), { nil: null }),
        updated: fc.integer({ min: 0 }),
        fileId: fc.option(fc.constantFrom('f1', 'e2e-sealed-file'), { nil: null }),
        sealed
    },
    { requiredKeys: ['id', 'type', 'version', 'versionNonce', 'isDeleted', 'updated', 'sealed'] }
);

const stranger = fc.string({ minLength: 1, maxLength: 12 }).filter((key) => !ENVELOPE_KEYS.includes(key));

/** Du bruit autour d'une enveloppe : des champs retirés, d'autres ajoutés, des valeurs de travers. */
const noisy = fc
    .tuple(
        envelope,
        fc.dictionary(fc.oneof(fc.constantFrom(...ENVELOPE_KEYS), stranger), fc.anything(), { maxKeys: 4 }),
        fc.subarray(ENVELOPE_KEYS)
    )
    .map(([base, over, dropped]) => {
        const el: Record<string, unknown> = { ...base, ...over };
        for (const key of dropped) delete el[key];
        return el as SceneElement;
    });

describe('fitsBoard, propriétés', () => {
    it('une enveloppe bien formée entre dans un tableau scellé, jamais dans un tableau ordinaire', () => {
        fc.assert(
            fc.property(envelope, (el) => {
                assert.equal(fitsBoard(el as SceneElement, true), true);
                assert.equal(fitsBoard(el as SceneElement, false), false);
            })
        );
    });

    it('un champ de plus, quel qu’il soit, la fait refuser', () => {
        fc.assert(
            fc.property(envelope, stranger, fc.anything(), (el, key, value) => {
                assert.equal(fitsBoard({ ...el, [key]: value } as SceneElement, true), false);
            })
        );
    });

    it('ce qu’un tableau scellé laisse entrer n’a que les champs de l’enveloppe, et un contenu scellé', () => {
        fc.assert(
            fc.property(noisy, (el) => {
                if (!fitsBoard(el, true)) return;
                assert.deepEqual(
                    Object.keys(el).filter((key) => !ENVELOPE_KEYS.includes(key)),
                    []
                );
                assert.equal(el.type, 'sealed');
                assert.equal(typeof el.sealed === 'string' && isItemSealed(el.sealed), true);
            })
        );
    });

    it('ne lève sur rien de ce qu’un navigateur peut envoyer', () => {
        fc.assert(
            fc.property(fc.object(), fc.boolean(), (el, sealedBoard) => {
                assert.equal(typeof fitsBoard(el as SceneElement, sealedBoard), 'boolean');
            })
        );
    });
});

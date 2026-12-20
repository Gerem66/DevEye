import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { importHeldKey, newClientKey, openSealed, seal, surrenderClientKey, type AesKey } from '@deveye/types/crypto';

import type { Database } from '@/db';
import { memoryClientKeys } from '@/db/repos/clientKeys.fake';
import { memoryMemberKeys } from '@/db/repos/memberKeys.fake';
import { FeatureError } from '@/features/_define';
import {
    addWrappedClientKey,
    holdClientKeys,
    listClientKeys,
    listWorkspaceClientKeys,
    recoveryCopies,
    restoreClientKeys,
    rewrapClientKeys,
    setRecoveryCopies
} from './clientKeys';
import { deviceCrypto, deviceKeys, freshKdf } from './debug/e2e/device';
import Encryption from './Encryption';

/**
 * Ce que le serveur fait des clés du navigateur : il les range, et refuse tout
 * geste sur le compte qui en laisserait une sans rien pour l'ouvrir.
 */

const crypt = new Encryption('a'.repeat(32), 'b'.repeat(32));
const stale = (error: unknown): boolean => error instanceof FeatureError && error.code === 'conflict';
const K1 = (letter: string): string => `K1.${letter.repeat(80)}`;

function setup() {
    const memory = memoryClientKeys();
    const sealed = memoryMemberKeys();
    return { ...memory, sealed, db: { ...memory, memberKeys: sealed.memberKeys } as unknown as Database };
}

async function sameKey(expected: AesKey, actual: AesKey): Promise<void> {
    const blob = await seal(deviceCrypto, expected, 1, 'la même');
    assert.equal(await openSealed(deviceCrypto, () => actual, blob), 'la même');
}

describe('les clés d’un compte sans chiffrement par mot de passe', () => {
    it('la première est tirée et gardée par le serveur, une fois', async () => {
        const { db, users } = setup();
        const first = await listClientKeys(db, crypt, 7, false);
        assert.equal(first.length, 1);
        assert.deepEqual(
            { ...first[0], held: '' },
            { kid: 1, state: 'current', wrapped: null, held: '', recoveryCopy: false }
        );
        assert.match(first[0].held ?? '', /^[A-Za-z0-9_-]{43}$/);
        // Scellée dans la base : la clé n'y est pas lisible.
        assert.ok(!users[0].escrow?.includes(first[0].held ?? ''));
        assert.deepEqual(await listClientKeys(db, crypt, 7, false), first);
        assert.notEqual((await listClientKeys(db, crypt, 8, false))[0].held, first[0].held);
    });

    it('le sceau ne s’ouvre que pour sa ligne', async () => {
        const { db, users } = setup();
        await listClientKeys(db, crypt, 7, false);
        await listClientKeys(db, crypt, 8, false);
        // Le blob d'un compte recopié sur la ligne d'un autre.
        users[1].escrow = users[0].escrow;
        await assert.rejects(listClientKeys(db, crypt, 8, false), /failed to decrypt/);
    });
});

describe('les clés d’un compte au chiffrement par mot de passe', () => {
    it('le serveur n’en tire aucune : c’est l’appareil qui les apporte, dans l’ordre', async () => {
        const { db } = setup();
        assert.deepEqual(await listClientKeys(db, crypt, 7, true), []);

        await assert.rejects(addWrappedClientKey(db, 7, { kid: 2, wrapped: K1('a') }), stale);
        await addWrappedClientKey(db, 7, { kid: 1, wrapped: K1('a') });
        await assert.rejects(addWrappedClientKey(db, 7, { kid: 1, wrapped: K1('b') }), stale);
        await addWrappedClientKey(db, 7, { kid: 2, wrapped: K1('b'), recoveryWrapped: K1('c') });

        assert.deepEqual(await listClientKeys(db, crypt, 7, true), [
            { kid: 1, state: 'retiring', wrapped: K1('a'), held: null, recoveryCopy: false },
            { kid: 2, state: 'current', wrapped: K1('b'), held: null, recoveryCopy: true }
        ]);
    });

    it('activer met en retrait la clé que le serveur gardait', async () => {
        const { db } = setup();
        const [held] = await listClientKeys(db, crypt, 7, false);
        await addWrappedClientKey(db, 7, { kid: 2, wrapped: K1('a') });
        const keys = await listClientKeys(db, crypt, 7, true);
        assert.deepEqual(keys[0], { ...held, state: 'retiring' });
        assert.equal(keys[1].state, 'current');
    });

    it('un changement de mot de passe doit apporter chaque clé emballée, ni plus ni moins', async () => {
        const { db } = setup();
        await listClientKeys(db, crypt, 7, false);
        await addWrappedClientKey(db, 7, { kid: 2, wrapped: K1('a') });
        await addWrappedClientKey(db, 7, { kid: 3, wrapped: K1('b') });

        for (const sent of [
            [],
            [{ kid: 2, wrapped: K1('x') }],
            [
                { kid: 2, wrapped: K1('x') },
                { kid: 2, wrapped: K1('y') }
            ],
            [
                { kid: 1, wrapped: K1('x') },
                { kid: 2, wrapped: K1('y') },
                { kid: 3, wrapped: K1('z') }
            ]
        ]) {
            await assert.rejects(rewrapClientKeys(db, 7, sent), stale);
        }
        await rewrapClientKeys(db, 7, [
            { kid: 3, wrapped: K1('z') },
            { kid: 2, wrapped: K1('y') }
        ]);
        const keys = await listClientKeys(db, crypt, 7, true);
        assert.deepEqual(
            keys.map((k) => k.wrapped),
            [null, K1('y'), K1('z')]
        );
    });

    it('un code de récupération neuf donne sa copie à chaque clé emballée', async () => {
        const { db } = setup();
        await addWrappedClientKey(db, 7, { kid: 1, wrapped: K1('a') });
        await assert.rejects(setRecoveryCopies(db, 7, []), stale);
        assert.deepEqual(await recoveryCopies(db, 7), []);
        await setRecoveryCopies(db, 7, [{ kid: 1, recoveryWrapped: K1('r') }]);
        assert.deepEqual(await recoveryCopies(db, 7), [{ kid: 1, recoveryWrapped: K1('r') }]);
    });

    it('désactiver remet chaque clé au serveur, qui rend ensuite la même', async () => {
        const { db, users } = setup();
        const kdf = freshKdf();
        const device = await deviceKeys('mot de passe', kdf);
        const recovery = await deviceKeys('K7H29QXM4ZPTRW8N', freshKdf());
        const ref = { userId: 7, kid: 1 };
        const made = await newClientKey(deviceCrypto, ref, device.kek, recovery.kek);
        await addWrappedClientKey(db, 7, { kid: 1, wrapped: made.wrapped, recoveryWrapped: made.recoveryWrapped });

        await assert.rejects(holdClientKeys(db, crypt, 7, []), stale);
        await assert.rejects(
            holdClientKeys(db, crypt, 7, [{ kid: 1, key: 'AAAA' }]),
            (error: unknown) => error instanceof FeatureError && error.code === 'validation'
        );
        const key = await surrenderClientKey(deviceCrypto, ref, device.kek, made.wrapped);
        await holdClientKeys(db, crypt, 7, [{ kid: 1, key }]);

        // Plus rien d'emballé : ni sous le mot de passe, ni sous le code.
        assert.equal(users[0].wrapped, null);
        assert.equal(users[0].recovery_wrapped, null);
        const [held] = await listClientKeys(db, crypt, 7, false);
        assert.equal(held.state, 'current');
        await sameKey(made.key, await importHeldKey(deviceCrypto, held.held ?? ''));
        // Rien à apporter la fois suivante : le serveur garde déjà tout.
        await holdClientKeys(db, crypt, 7, []);
    });

    it('après un oubli, une clé revient par sa copie, et celle qui n’en avait pas est perdue sans rendre son rang', async () => {
        const { db } = setup();
        await listClientKeys(db, crypt, 7, false);
        await addWrappedClientKey(db, 7, { kid: 2, wrapped: K1('a'), recoveryWrapped: K1('r') });
        await addWrappedClientKey(db, 7, { kid: 3, wrapped: K1('b') });

        await assert.rejects(restoreClientKeys(db, 7, []), stale);
        await assert.rejects(restoreClientKeys(db, 7, [{ kid: 3, wrapped: K1('x'), recoveryWrapped: K1('y') }]), stale);
        assert.deepEqual(await restoreClientKeys(db, 7, [{ kid: 2, wrapped: K1('x'), recoveryWrapped: K1('y') }]), {
            lost: 1
        });
        assert.deepEqual(await listClientKeys(db, crypt, 7, true), [
            // Celle que le serveur gardait n'a rien perdu.
            { ...(await listClientKeys(db, crypt, 7, true))[0], kid: 1, state: 'retiring', wrapped: null },
            { kid: 2, state: 'retiring', wrapped: K1('x'), held: null, recoveryCopy: true }
        ]);
        // Ce que la clé 3 scellait porte encore son rang : la suivante ne le reprend pas.
        await assert.rejects(addWrappedClientKey(db, 7, { kid: 3, wrapped: K1('c') }), stale);
        await addWrappedClientKey(db, 7, { kid: 4, wrapped: K1('c') });
        assert.deepEqual(
            (await db.userClientKeys.list(7)).map((r) => [r.kid, r.state, r.wrapped !== null]),
            [
                [1, 'retiring', false],
                [2, 'retiring', true],
                [3, 'lost', false],
                [4, 'current', true]
            ]
        );
    });
});

describe('les clés d’un espace partagé', () => {
    it('sont tirées et gardées par le serveur, une par espace', async () => {
        const { db } = setup();
        const first = await listWorkspaceClientKeys(db, crypt, 3);
        assert.equal(first.length, 1);
        assert.equal(first[0].kid, 1);
        assert.match(first[0].held, /^[A-Za-z0-9_-]{43}$/);
        assert.deepEqual(await listWorkspaceClientKeys(db, crypt, 3), first);
        assert.notEqual((await listWorkspaceClientKeys(db, crypt, 4))[0].held, first[0].held);
    });
});

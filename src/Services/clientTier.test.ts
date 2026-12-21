import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isStaleKeyRefusal } from '@deveye/types';

import type { Database } from '@/db';
import { memoryClientKeys } from '@/db/repos/clientKeys.fake';
import { memoryMemberKeys } from '@/db/repos/memberKeys.fake';
import { FeatureError } from '@/features/_define';
import { assertFresh, featureTierKeysOf, heldCipher, tierKeysOf, type TierScope } from './clientTier';
import Encryption from './Encryption';

const crypt = new Encryption('a'.repeat(32), 'b'.repeat(32));
const SHARED: TierScope = { id: 9, kind: 'shared', ownerUserId: 1 };

function space() {
    const escrow = memoryClientKeys();
    const sealed = memoryMemberKeys();
    const db = {
        workspaceClientKeys: escrow.workspaceClientKeys,
        memberKeys: sealed.memberKeys
    } as unknown as Database;
    return { db, escrow, sealed };
}

const refused = (code: string) => (error: unknown) => error instanceof FeatureError && error.code === code;

describe('featureTierKeysOf', () => {
    it('rend les clés de l’espace à une fonctionnalité qui n’est pas scellée de bout en bout', async () => {
        const { db } = space();
        const keys = await featureTierKeysOf(db, crypt, SHARED, 'notes');
        assert.deepEqual(keys, await tierKeysOf(db, crypt, SHARED));
        assert.equal(keys.current, 1);
        assert.ok(heldCipher(keys, 'notes'));
    });

    it('fait sceller sous la clé des membres, que le serveur ne garde pas, et relire sous celles de l’espace', async () => {
        const { db, sealed } = space();
        await tierKeysOf(db, crypt, SHARED);
        await sealed.memberKeys.seal(9, 'password', 1);
        await sealed.memberKeys.insertKey(9, 'password', 2, 1);

        const keys = await featureTierKeysOf(db, crypt, SHARED, 'password');
        assert.equal(keys.current, 2);
        assert.deepEqual([...keys.kids].sort(), [1, 2]);
        assert.deepEqual([...keys.held.keys()], [1]);
        // Ni conversion ni export par le serveur : il n'a pas la clé.
        assert.equal(heldCipher(keys, 'password'), null);

        assert.doesNotThrow(() => assertFresh(keys, 'S1.2.AAAA'));
        assert.throws(() => assertFresh(keys, 'S1.1.AAAA'), refused('conflict'));
        // Le refus dit sa raison : l'appareil relit ses clés et rescelle, sans rien montrer.
        assert.throws(() => assertFresh(keys, 'S1.1.AAAA'), isStaleKeyRefusal);
        assert.throws(
            () => assertFresh(keys, 'pas une cellule'),
            (error) => refused('validation')(error) && !isStaleKeyRefusal(error)
        );

        // Les autres fonctionnalités de l'espace restent sous sa clé.
        const others = await featureTierKeysOf(db, crypt, SHARED, 'notes');
        assert.equal(others.current, 1);
        assert.deepEqual([...others.kids], [1]);
    });

    it('fait sceller de nouveau sous la clé de l’espace quand celle des membres est en retrait', async () => {
        const { db, sealed } = space();
        await tierKeysOf(db, crypt, SHARED);
        await sealed.memberKeys.seal(9, 'password', 1);
        await sealed.memberKeys.insertKey(9, 'password', 2, 1);
        await sealed.memberKeys.beginUnsealing(9, 'password', 1_700_000_100);

        const keys = await featureTierKeysOf(db, crypt, SHARED, 'password');
        assert.equal(keys.current, 1);
        assert.deepEqual([...keys.kids].sort(), [1, 2]);
        assert.ok(heldCipher(keys, 'password'));
        assert.doesNotThrow(() => assertFresh(keys, 'S1.1.AAAA'));
        assert.throws(() => assertFresh(keys, 'S1.2.AAAA'), isStaleKeyRefusal);
    });
});

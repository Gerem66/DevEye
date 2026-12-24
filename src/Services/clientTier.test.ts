import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isStaleKeyRefusal, type UserSecretKeyRow } from '@deveye/types';

import type { Database } from '@/db';
import { memoryClientKeys } from '@/db/repos/clientKeys.fake';
import { memoryMemberKeys } from '@/db/repos/memberKeys.fake';
import { FeatureError } from '@/features/_define';
import { assertFresh, currentOf, featureTierKeysOf, heldCipher, tierKeysOf, type TierScope } from './clientTier';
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
        assert.deepEqual(currentOf(keys), { kid: 1, held: true });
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
        assert.deepEqual(currentOf(keys), { kid: 2, held: false });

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
        assert.deepEqual(currentOf(keys), { kid: 1, held: true });
        assert.doesNotThrow(() => assertFresh(keys, 'S1.1.AAAA'));
        assert.throws(() => assertFresh(keys, 'S1.2.AAAA'), isStaleKeyRefusal);
    });
});

describe('tierKeysOf, dans un espace personnel', () => {
    const PERSONAL: TierScope = { id: 3, kind: 'personal', ownerUserId: 1 };
    const WRAPPED = `K1.${'A'.repeat(80)}`;

    /** Un compte, chiffré par mot de passe ou non, avec ou sans code de récupération. */
    function account(wrapMode: 'password' | 'server', recovery: boolean) {
        const keys = memoryClientKeys();
        const row = {
            user_id: 1,
            wrap_mode: wrapMode,
            recovery_wrapped: recovery ? 'copie' : null,
            recovery_salt: recovery ? Buffer.alloc(16) : null,
            recovery_version: 1
        } as unknown as UserSecretKeyRow;
        const db = {
            userClientKeys: keys.userClientKeys,
            userSecretKeys: { get: async () => row }
        } as unknown as Database;
        return { db, keys };
    }

    it('refuse une cellule sous une clé que le code de récupération du compte ne couvre pas encore', async () => {
        const { db, keys } = account('password', true);
        await keys.userClientKeys.insertWrapped(1, 1, WRAPPED, null);

        const lagging = await tierKeysOf(db, crypt, PERSONAL);
        assert.equal(lagging.uncovered, true);
        // Le refus d'une clé périmée : l'appareil relit ses clés, et y trouve le code à noter.
        assert.throws(() => assertFresh(lagging, 'S1.1.AAAA'), isStaleKeyRefusal);
        assert.throws(() => assertFresh(lagging, 'S1.1.AAAA'), /ne couvre pas encore votre clé de chiffrement/);
        assert.throws(() => assertFresh(lagging, 'en clair'), refused('validation'));

        await keys.userClientKeys.setRecoveryCopy(1, 1, WRAPPED);
        const covered = await tierKeysOf(db, crypt, PERSONAL);
        assert.equal(covered.uncovered, false);
        assert.doesNotThrow(() => assertFresh(covered, 'S1.1.AAAA'));
    });

    it('ne regarde que la clé courante : une clé en retrait ne reçoit plus rien', async () => {
        const { db, keys } = account('password', true);
        await keys.userClientKeys.insertWrapped(1, 1, WRAPPED, null);
        await keys.userClientKeys.insertWrapped(1, 2, WRAPPED, WRAPPED);
        await keys.userClientKeys.retireOthers(1, 2);

        const tier = await tierKeysOf(db, crypt, PERSONAL);
        assert.deepEqual([tier.current, tier.uncovered], [2, false]);
        assert.doesNotThrow(() => assertFresh(tier, 'S1.2.AAAA'));
    });

    it('n’attend rien d’un compte sans code de récupération, ni d’une clé que le serveur garde', async () => {
        const bare = account('password', false);
        await bare.keys.userClientKeys.insertWrapped(1, 1, WRAPPED, null);
        const tier = await tierKeysOf(bare.db, crypt, PERSONAL);
        assert.equal(tier.uncovered, false);
        assert.doesNotThrow(() => assertFresh(tier, 'S1.1.AAAA'));
        assert.deepEqual(currentOf(tier), { kid: 1, held: false });

        const held = await tierKeysOf(account('server', false).db, crypt, PERSONAL);
        assert.deepEqual([held.current, held.uncovered, held.held.size], [1, false, 1]);
        assert.deepEqual(currentOf(held), { kid: 1, held: true });
    });
});

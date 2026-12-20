import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { memoryIdentityKeys } from '@/db/repos/identityKeys.fake';
import { FeatureError } from '@/features/_define';
import {
    accountIdentity,
    addIdentity,
    announceIdentity,
    dropIdentity,
    identityRecoveryCopy,
    restoreIdentity,
    rewrapIdentity,
    setIdentityRecoveryCopy
} from './identityKeys';

const USER = 4;
const PAIR = { publicKey: 'clé-publique', wrapped: 'I1.mot-de-passe', recoveryWrapped: 'I1.code' };
const stale = (error: unknown): boolean => error instanceof FeatureError && error.code === 'conflict';

async function account(identity?: { publicKey: string; wrapped: string; recoveryWrapped?: string }) {
    const db = memoryIdentityKeys();
    if (identity) await addIdentity(db, USER, identity);
    return db;
}

describe('la paire de clés d’un compte', () => {
    it('se pose une fois : un second appareil relit celle du premier', async () => {
        const db = await account(PAIR);
        await assert.rejects(addIdentity(db, USER, { publicKey: 'autre', wrapped: 'I1.autre' }), stale);
        assert.deepEqual(await accountIdentity(db, USER), {
            publicKey: PAIR.publicKey,
            wrapped: PAIR.wrapped,
            recoveryCopy: true
        });
        assert.equal(await accountIdentity(db, USER + 1), null);
    });

    it('suit un changement de mot de passe, qui est refusé s’il l’oublie ou en invente une', async () => {
        const db = await account(PAIR);
        await assert.rejects(rewrapIdentity(db, USER, undefined), stale);
        await rewrapIdentity(db, USER, { wrapped: 'I1.nouveau' });
        assert.equal(db.rows[0].wrapped, 'I1.nouveau');
        assert.equal(db.rows[0].recovery_wrapped, PAIR.recoveryWrapped);

        const none = await account();
        await rewrapIdentity(none, USER, undefined);
        await assert.rejects(rewrapIdentity(none, USER, { wrapped: 'I1.nouveau' }), stale);
        assert.deepEqual(none.rows, []);
    });

    it('reçoit sa copie sous un code de récupération neuf, de la même façon', async () => {
        const db = await account({ publicKey: PAIR.publicKey, wrapped: PAIR.wrapped });
        assert.equal(await identityRecoveryCopy(db, USER), null);
        await assert.rejects(setIdentityRecoveryCopy(db, USER, undefined), stale);
        await setIdentityRecoveryCopy(db, USER, { recoveryWrapped: 'I1.code-neuf' });
        assert.deepEqual(await identityRecoveryCopy(db, USER), { recoveryWrapped: 'I1.code-neuf' });

        const none = await account();
        await setIdentityRecoveryCopy(none, USER, undefined);
        await assert.rejects(setIdentityRecoveryCopy(none, USER, { recoveryWrapped: 'I1.code-neuf' }), stale);
    });

    it('revient d’un mot de passe oublié quand le code la couvrait', async () => {
        const db = await account(PAIR);
        await assert.rejects(restoreIdentity(db, USER, undefined), stale);
        const restored = { wrapped: 'I1.nouveau', recoveryWrapped: 'I1.code-neuf' };
        assert.deepEqual(await restoreIdentity(db, USER, restored), { lost: false });
        assert.deepEqual(db.rows, [
            {
                user_id: USER,
                public_key: PAIR.publicKey,
                wrapped: restored.wrapped,
                recovery_wrapped: restored.recoveryWrapped
            }
        ]);
    });

    it('est retirée par un mot de passe oublié quand le code ne la couvrait pas', async () => {
        const db = await account({ publicKey: PAIR.publicKey, wrapped: PAIR.wrapped });
        await assert.rejects(restoreIdentity(db, USER, { wrapped: 'I1.x', recoveryWrapped: 'I1.y' }), stale);
        assert.equal(db.rows.length, 1);
        assert.deepEqual(await restoreIdentity(db, USER, undefined), { lost: true });
        assert.deepEqual(db.rows, []);
        // Un compte qui n'en avait pas n'a rien perdu.
        assert.deepEqual(await restoreIdentity(db, USER, undefined), { lost: false });
    });

    it('disparaît quand le compte renonce au chiffrement par mot de passe', async () => {
        const db = await account(PAIR);
        await dropIdentity(db, USER);
        assert.deepEqual(db.rows, []);
    });

    it('ne donne à un espace que les clés publiques de ses membres', async () => {
        const db = memoryIdentityKeys(new Map([[9, [USER, 6]]]));
        await addIdentity(db, USER, PAIR);
        await addIdentity(db, 5, { publicKey: 'hors-espace', wrapped: 'I1.x' });
        assert.deepEqual(await db.userIdentityKeys.publicKeysOfMembers(9), [
            { user_id: USER, public_key: PAIR.publicKey }
        ]);
        assert.deepEqual(await db.userIdentityKeys.publicKeysOfMembers(10), []);
    });
});

describe('l’annonce d’une paire qui naît ou qui part', () => {
    const db = {
        workspaces: {
            findAccessibleByUser: async () => [
                { id: 1, kind: 'personal' },
                { id: 2, kind: 'shared' },
                { id: 3, kind: 'shared' }
            ]
        },
        workspaceMembers: {
            listByWorkspaceIds: async (ids: number[]) =>
                [
                    { user_id: USER, workspace_id: 2 },
                    { user_id: 8, workspace_id: 2 },
                    { user_id: USER, workspace_id: 3 },
                    { user_id: 9, workspace_id: 3 },
                    { user_id: USER, workspace_id: 1 }
                ].filter((m) => ids.includes(m.workspace_id))
        }
    } as unknown as Parameters<typeof announceIdentity>[0];

    it('va à chaque membre de ses espaces partagés, lui compris, et à personne d’autre', async () => {
        const told: [number, number, readonly string[]][] = [];
        await announceIdentity(
            db,
            { userChanged: (userId, workspaceId, topics) => void told.push([userId, workspaceId, topics]) },
            USER
        );
        assert.deepEqual(told, [
            [USER, 2, ['workspace']],
            [8, 2, ['workspace']],
            [USER, 3, ['workspace']],
            [9, 3, ['workspace']]
        ]);
    });

    it('ne lit rien sans diffusion en direct', async () => {
        await announceIdentity(null as unknown as Parameters<typeof announceIdentity>[0], undefined, USER);
    });
});

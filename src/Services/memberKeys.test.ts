import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { WorkspaceRoleRow } from '@deveye/types';

import type { Database } from '@/db';
import { memoryIdentityKeys } from '@/db/repos/identityKeys.fake';
import { memoryMemberKeys } from '@/db/repos/memberKeys.fake';
import {
    eligible,
    entitled,
    forgetCopiesOf,
    holdersOf,
    markDeparture,
    reconcile,
    rightsChanged,
    soleHoldings,
    standings,
    waitingFor
} from './memberKeys';

const WS = 5;
const OWNER = 1;
const WRITER = 2;
const READER = 3;
const NOTES_ONLY = 4;
const NO_ROLE = 6;

const role = (id: number, features: { feature: string; access: 'read' | 'write' }[]): WorkspaceRoleRow => ({
    id,
    workspace_id: WS,
    name: `Rôle ${id}`,
    color: '',
    position: 0,
    all_features: 0,
    is_default: 0,
    created: 0,
    capabilities: '[]',
    features: JSON.stringify(features)
});

/**
 * Un espace partagé : son propriétaire, un membre qui écrit au coffre, un qui
 * le lit, un qui n'a que les notes, un sans rôle. Seuls les trois premiers ont
 * une paire de clés.
 */
function space() {
    const sealed = memoryMemberKeys();
    const identities = memoryIdentityKeys(new Map([[WS, [OWNER, WRITER, READER, NOTES_ONLY, NO_ROLE]]]));
    const roles = new Map([
        [10, role(10, [{ feature: 'password', access: 'write' }])],
        [11, role(11, [{ feature: 'password', access: 'read' }])],
        [12, role(12, [{ feature: 'notes', access: 'write' }])]
    ]);
    const members = new Map<number, number | null>([
        [OWNER, null],
        [WRITER, 10],
        [READER, 11],
        [NOTES_ONLY, 12],
        [NO_ROLE, null]
    ]);
    const db = {
        workspaces: {
            findById: async (id: number) => (id === WS ? { id: WS, owner_user_id: OWNER, kind: 'shared' } : null)
        },
        workspaceRoles: {
            listByWorkspace: async () => [...roles.values()],
            memberRoles: async () => [...members].map(([userId, roleId]) => ({ userId, roleId }))
        },
        memberKeys: sealed.memberKeys,
        userIdentityKeys: identities.userIdentityKeys
    } as unknown as Database;
    return { db, sealed, identities, roles, members };
}

type Space = ReturnType<typeof space>;

async function identify(s: Space, ...userIds: number[]): Promise<void> {
    for (const userId of userIds) await s.identities.userIdentityKeys.insert(userId, `clé-${userId}`, 'I1', null);
}

/** Scelle une fonctionnalité sous une clé que ces comptes détiennent. */
async function seal(s: Space, feature: string, kid: number, holders: number[]): Promise<number> {
    await s.sealed.memberKeys.seal(WS, feature, OWNER);
    const keyId = await s.sealed.memberKeys.insertKey(WS, feature, kid, OWNER);
    assert.ok(keyId !== null);
    for (const userId of holders) {
        await s.sealed.memberKeys.insertCopy({
            key_id: keyId,
            workspace_id: WS,
            user_id: userId,
            sealed: `M1-${userId}`,
            sender_key: `clé-${OWNER}`,
            sealed_by: OWNER
        });
    }
    return keyId;
}

describe('entitled', () => {
    it('donne droit au propriétaire et aux membres dont le rôle ouvre la fonctionnalité, en lecture comme en écriture', async () => {
        const { db } = space();
        const rights = await entitled(db, WS, ['password', 'notes']);
        assert.deepEqual([...(rights.get('password') ?? [])].sort(), [OWNER, WRITER, READER]);
        assert.deepEqual([...(rights.get('notes') ?? [])].sort(), [OWNER, NOTES_ONLY]);
    });

    it('ne donne droit à personne dans un espace qui n’existe pas', async () => {
        const { db } = space();
        assert.equal((await entitled(db, 99, ['password'])).get('password')?.size, 0);
    });
});

describe('reconcile', () => {
    it('ne touche à rien tant que chaque détenteur a encore le droit', async () => {
        const s = space();
        await seal(s, 'password', 2, [OWNER, WRITER, READER]);
        const [state] = await reconcile(s.db, WS, 1000);
        assert.deepEqual(holdersOf(state).sort(), [OWNER, WRITER, READER]);
        assert.equal(state.row.renewal_due, null);
        assert.equal(s.sealed.copies.length, 3);
    });

    it('retire l’exemplaire d’un membre parti et note la clé à renouveler', async () => {
        const s = space();
        await seal(s, 'password', 2, [OWNER, WRITER, READER]);
        s.members.delete(WRITER);
        const [state] = await reconcile(s.db, WS, 1000);
        assert.deepEqual(holdersOf(state).sort(), [OWNER, READER]);
        assert.equal(state.row.renewal_due, 1000);
        assert.equal(s.sealed.features[0].renewal_due, 1000);
        assert.deepEqual(s.sealed.copies.map((c) => c.user_id).sort(), [OWNER, READER]);
    });

    it('fait de même pour un rôle qui n’ouvre plus la fonctionnalité, et pour un rôle retiré', async () => {
        const s = space();
        await seal(s, 'password', 2, [OWNER, WRITER, READER]);
        s.roles.set(11, role(11, [{ feature: 'notes', access: 'read' }]));
        s.members.set(WRITER, null);
        const [state] = await reconcile(s.db, WS, 1000);
        assert.deepEqual(holdersOf(state), [OWNER]);
        assert.equal(state.row.renewal_due, 1000);
    });

    it('garde la date du premier départ', async () => {
        const s = space();
        await seal(s, 'password', 2, [OWNER, WRITER, READER]);
        s.members.delete(WRITER);
        await reconcile(s.db, WS, 1000);
        s.members.delete(READER);
        const [state] = await reconcile(s.db, WS, 2000);
        assert.equal(state.row.renewal_due, 1000);
        assert.deepEqual(holdersOf(state), [OWNER]);
    });

    it('juge chaque fonctionnalité sur son propre droit', async () => {
        const s = space();
        await seal(s, 'password', 2, [OWNER, WRITER]);
        await seal(s, 'notes', 3, [OWNER, NOTES_ONLY]);
        // Il perd les notes, pas le coffre : seul son exemplaire des notes part.
        s.roles.set(12, role(12, [{ feature: 'password', access: 'read' }]));
        const states = await reconcile(s.db, WS, 1000);
        const notes = states.find((st) => st.row.feature === 'notes');
        const vault = states.find((st) => st.row.feature === 'password');
        assert.ok(notes && vault);
        assert.deepEqual(holdersOf(notes), [OWNER]);
        assert.equal(notes.row.renewal_due, 1000);
        assert.deepEqual(holdersOf(vault).sort(), [OWNER, WRITER]);
        assert.equal(vault.row.renewal_due, null);
    });

    it('ne rend rien d’un espace sans fonctionnalité scellée', async () => {
        assert.deepEqual(await reconcile(space().db, WS), []);
    });
});

describe('un compte qui disparaît, ou dont la paire de clés se perd', () => {
    it('markDeparture note à renouveler les clés qu’il tenait, et elles seules', async () => {
        const s = space();
        await seal(s, 'password', 2, [OWNER, WRITER]);
        await seal(s, 'notes', 3, [OWNER]);
        await markDeparture(s.db, WRITER, 1000);
        assert.equal(s.sealed.features.find((f) => f.feature === 'password')?.renewal_due, 1000);
        assert.equal(s.sealed.features.find((f) => f.feature === 'notes')?.renewal_due, null);
    });

    it('forgetCopiesOf retire ses exemplaires sans rien noter : il a gardé ses droits', async () => {
        const s = space();
        await seal(s, 'password', 2, [OWNER, WRITER]);
        await forgetCopiesOf(s.db, WRITER);
        assert.deepEqual(
            s.sealed.copies.map((c) => c.user_id),
            [OWNER]
        );
        assert.equal(s.sealed.features[0].renewal_due, null);
    });

    it('soleHoldings nomme ce que lui seul peut encore ouvrir', async () => {
        const s = space();
        await seal(s, 'password', 2, [OWNER]);
        await seal(s, 'notes', 3, [OWNER, NOTES_ONLY]);
        assert.deepEqual(await soleHoldings(s.db, OWNER), [{ workspaceId: WS, feature: 'password' }]);
        assert.deepEqual(await soleHoldings(s.db, NOTES_ONLY), []);
        assert.deepEqual(await soleHoldings(s.db, WRITER), []);
    });
});

describe('où en est chaque membre', () => {
    it('détient, attend, ou ne peut rien recevoir sans paire de clés', async () => {
        const s = space();
        await identify(s, OWNER, WRITER);
        await seal(s, 'password', 2, [OWNER]);
        const [state] = await reconcile(s.db, WS);
        const identities = await eligible(s.db, WS);
        assert.deepEqual(standings(state.entitled, identities, state), [
            { userId: OWNER, standing: 'holder' },
            { userId: WRITER, standing: 'waiting' },
            { userId: READER, standing: 'blocked' }
        ]);
        assert.deepEqual(waitingFor(state, identities), [{ userId: WRITER, publicKey: `clé-${WRITER}` }]);
    });

    it('avant le scellement, personne ne détient rien', async () => {
        const s = space();
        await identify(s, OWNER);
        const rights = (await entitled(s.db, WS, ['password'])).get('password');
        assert.ok(rights);
        assert.deepEqual(standings(rights, await eligible(s.db, WS), undefined), [
            { userId: OWNER, standing: 'waiting' },
            { userId: WRITER, standing: 'blocked' },
            { userId: READER, standing: 'blocked' }
        ]);
    });

    it('n’attend pas celui qui n’a pas droit à la fonctionnalité, paire de clés ou non', async () => {
        const s = space();
        await identify(s, OWNER, NOTES_ONLY, NO_ROLE);
        await seal(s, 'password', 2, [OWNER]);
        const [state] = await reconcile(s.db, WS);
        assert.deepEqual(waitingFor(state, await eligible(s.db, WS)), []);
    });
});

describe('rightsChanged', () => {
    const told = () => {
        const calls: [number, number, readonly string[]][] = [];
        return {
            calls,
            live: {
                userChanged: (userId: number, ws: number, topics: readonly string[]) => calls.push([userId, ws, topics])
            }
        };
    };

    it('prévient chaque détenteur, par compte, qu’un membre attend la clé', async () => {
        const s = space();
        await identify(s, OWNER, WRITER, READER);
        await seal(s, 'password', 2, [OWNER, WRITER]);
        const { calls, live } = told();
        await rightsChanged(s.db, live, WS);
        assert.deepEqual(calls, [
            [OWNER, WS, ['workspace']],
            [WRITER, WS, ['workspace']]
        ]);
    });

    it('ne dérange personne quand nul n’attend, et retire tout de même l’exemplaire de qui n’a plus droit', async () => {
        const s = space();
        await identify(s, OWNER, WRITER);
        await seal(s, 'password', 2, [OWNER, WRITER]);
        s.members.set(WRITER, 12);
        const { calls, live } = told();
        await rightsChanged(s.db, live, WS);
        assert.deepEqual(calls, []);
        assert.deepEqual(
            (await s.sealed.memberKeys.copies(WS)).map((c) => c.user_id),
            [OWNER]
        );
        // Sans transport (une tâche de fond), le retrait se fait pareil.
        s.members.set(OWNER, null);
        await rightsChanged(s.db, undefined, WS);
    });
});

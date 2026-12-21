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
    keepRenewalLease,
    leaseOf,
    markDeparture,
    reconcile,
    releaseRenewalLease,
    renewalDueOf,
    renewalLease,
    resetRenewalLeasesForTest,
    retiringOf,
    rightsChanged,
    soleHoldings,
    standings,
    takeRenewalLease,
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
    const sealed = memoryMemberKeys(undefined, (userId) => `compte-${userId}`);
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
        assert.deepEqual([...(rights.get('password')?.members ?? [])].sort(), [OWNER, WRITER, READER]);
        assert.deepEqual([...(rights.get('notes')?.members ?? [])].sort(), [OWNER, NOTES_ONLY]);
    });

    it('distingue ceux qui peuvent y écrire', async () => {
        const { db } = space();
        const rights = await entitled(db, WS, ['password']);
        assert.deepEqual([...(rights.get('password')?.writers ?? [])].sort(), [OWNER, WRITER]);
    });

    it('ne donne droit à personne dans un espace qui n’existe pas', async () => {
        const { db } = space();
        assert.equal((await entitled(db, 99, ['password'])).get('password')?.members.size, 0);
    });
});

describe('reconcile', () => {
    it('ne touche à rien tant que chaque détenteur a encore le droit', async () => {
        const s = space();
        await seal(s, 'password', 2, [OWNER, WRITER, READER]);
        const [state] = await reconcile(s.db, WS, 1000);
        assert.deepEqual(holdersOf(state).sort(), [OWNER, WRITER, READER]);
        assert.equal(renewalDueOf(state), null);
        assert.deepEqual([...state.writers].sort(), [OWNER, WRITER]);
        assert.equal(s.sealed.copies.length, 3);
    });

    it('retire l’exemplaire d’un membre parti et note son départ : la clé est à renouveler', async () => {
        const s = space();
        await seal(s, 'password', 2, [OWNER, WRITER, READER]);
        s.members.delete(WRITER);
        const [state] = await reconcile(s.db, WS, 1000);
        assert.deepEqual(holdersOf(state).sort(), [OWNER, READER]);
        assert.equal(renewalDueOf(state), 1000);
        assert.deepEqual(
            state.departed.map((d) => [d.user_id, d.username, d.left_at]),
            [[WRITER, `compte-${WRITER}`, 1000]]
        );
        assert.deepEqual(s.sealed.copies.map((c) => c.user_id).sort(), [OWNER, READER]);
        // Relu, rien de plus : son exemplaire est parti, son départ est déjà noté.
        const [again] = await reconcile(s.db, WS, 2000);
        assert.equal(again.departed.length, 1);
    });

    it('fait de même pour un rôle qui n’ouvre plus la fonctionnalité, et pour un rôle retiré', async () => {
        const s = space();
        await seal(s, 'password', 2, [OWNER, WRITER, READER]);
        s.roles.set(11, role(11, [{ feature: 'notes', access: 'read' }]));
        s.members.set(WRITER, null);
        const [state] = await reconcile(s.db, WS, 1000);
        assert.deepEqual(holdersOf(state), [OWNER]);
        assert.equal(renewalDueOf(state), 1000);
        assert.deepEqual(state.departed.map((d) => d.user_id).sort(), [WRITER, READER]);
    });

    it('garde la date du premier départ', async () => {
        const s = space();
        await seal(s, 'password', 2, [OWNER, WRITER, READER]);
        s.members.delete(WRITER);
        await reconcile(s.db, WS, 1000);
        s.members.delete(READER);
        const [state] = await reconcile(s.db, WS, 2000);
        assert.equal(renewalDueOf(state), 1000);
        assert.deepEqual(holdersOf(state), [OWNER]);
    });

    it('oublie le départ de celui à qui le droit est rendu avant le renouvellement', async () => {
        const s = space();
        await seal(s, 'password', 2, [OWNER, WRITER, READER]);
        s.members.delete(WRITER);
        s.members.delete(READER);
        await reconcile(s.db, WS, 1000);
        s.members.set(WRITER, 10);
        const [state] = await reconcile(s.db, WS, 2000);
        assert.deepEqual(
            state.departed.map((d) => d.user_id),
            [READER]
        );
        s.members.set(READER, 11);
        const [settled] = await reconcile(s.db, WS, 3000);
        assert.equal(renewalDueOf(settled), null);
        // Il attend de nouveau : son exemplaire, lui, ne revient pas.
        assert.deepEqual(holdersOf(settled), [OWNER]);
    });

    it('ne note pas le départ de qui n’avait qu’une clé en retrait', async () => {
        const s = space();
        const old = await seal(s, 'password', 2, [OWNER, WRITER, READER]);
        const next = await seal(s, 'password', 3, [OWNER, WRITER]);
        await s.sealed.memberKeys.retireOthers(WS, 'password', next);
        s.members.delete(READER);
        const [state] = await reconcile(s.db, WS, 1000);
        assert.equal(renewalDueOf(state), null);
        assert.deepEqual(
            retiringOf(state).map((key) => key.id),
            [old]
        );
        assert.deepEqual(
            s.sealed.copies.filter((c) => c.key_id === old).map((c) => c.user_id),
            [OWNER, WRITER]
        );
    });

    it('après le renouvellement, garde le nom de ceux qu’il a suivis et ne redemande rien', async () => {
        const s = space();
        await seal(s, 'password', 2, [OWNER, WRITER, READER]);
        s.members.delete(READER);
        await reconcile(s.db, WS, 1000);
        await s.sealed.memberKeys.markRenewed(WS, 'password', 1500);
        const [state] = await reconcile(s.db, WS, 2000);
        assert.equal(renewalDueOf(state), null);
        assert.deepEqual(
            state.renewed.map((d) => [d.user_id, d.renewed_at]),
            [[READER, 1500]]
        );
        // Un renouvellement plus tard, seuls ses propres départs restent.
        s.members.delete(WRITER);
        await reconcile(s.db, WS, 3000);
        await s.sealed.memberKeys.markRenewed(WS, 'password', 3500);
        const [later] = await reconcile(s.db, WS, 4000);
        assert.deepEqual(
            later.renewed.map((d) => d.user_id),
            [WRITER]
        );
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
        assert.equal(renewalDueOf(notes), 1000);
        assert.deepEqual(holdersOf(vault).sort(), [OWNER, WRITER]);
        assert.equal(renewalDueOf(vault), null);
    });

    it('ne rend rien d’un espace sans fonctionnalité scellée', async () => {
        assert.deepEqual(await reconcile(space().db, WS), []);
    });
});

describe('un compte qui disparaît, ou dont la paire de clés se perd', () => {
    it('markDeparture note son départ là où il tenait la clé courante, et là seulement', async () => {
        const s = space();
        await seal(s, 'password', 2, [OWNER, WRITER]);
        await seal(s, 'notes', 3, [OWNER]);
        await markDeparture(s.db, WRITER, 1000);
        assert.deepEqual(
            s.sealed.departures.map((d) => [d.feature, d.user_id, d.left_at]),
            [['password', WRITER, 1000]]
        );
    });

    it('forgetCopiesOf retire ses exemplaires sans rien noter : il a gardé ses droits', async () => {
        const s = space();
        await seal(s, 'password', 2, [OWNER, WRITER]);
        await forgetCopiesOf(s.db, WRITER);
        assert.deepEqual(
            s.sealed.copies.map((c) => c.user_id),
            [OWNER]
        );
        assert.equal(s.sealed.departures.length, 0);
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
        const rights = (await entitled(s.db, WS, ['password'])).get('password')?.members;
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

    it('ne dérange personne quand nul n’attend et que rien n’est à renouveler', async () => {
        const s = space();
        await identify(s, OWNER, WRITER);
        await seal(s, 'password', 2, [OWNER, WRITER]);
        const { calls, live } = told();
        await rightsChanged(s.db, live, WS);
        assert.deepEqual(calls, []);
    });

    it('prévient les détenteurs qui restent que la clé est à renouveler, où qu’ils soient assis', async () => {
        const s = space();
        await identify(s, OWNER, WRITER);
        await seal(s, 'password', 2, [OWNER, WRITER]);
        s.members.set(WRITER, 12);
        const { calls, live } = told();
        await rightsChanged(s.db, live, WS);
        assert.deepEqual(calls, [[OWNER, WS, ['workspace']]]);
        assert.deepEqual(
            (await s.sealed.memberKeys.copies(WS)).map((c) => c.user_id),
            [OWNER]
        );
        // Sans transport (une tâche de fond), le retrait se fait pareil.
        s.members.set(OWNER, null);
        await rightsChanged(s.db, undefined, WS);
    });
});

describe('le bail sur la clé d’une fonctionnalité', () => {
    const T0 = 1_000_000;
    const FIVE_MINUTES = 5 * 60_000;

    it('va à la première session, que les autres voient tenir jusqu’à son échéance', () => {
        resetRenewalLeasesForTest();
        const first = takeRenewalLease(WS, 'password', OWNER, 'session-a', T0);
        assert.equal(first.mine, true);
        assert.deepEqual(leaseOf(first.lease), { userId: OWNER, until: (T0 + FIVE_MINUTES) / 1000 });
        const second = takeRenewalLease(WS, 'password', WRITER, 'session-b', T0 + 1000);
        assert.equal(second.mine, false);
        assert.equal(second.lease.userId, OWNER);
        // Un autre onglet du même compte n'est pas la même session.
        assert.equal(takeRenewalLease(WS, 'password', OWNER, 'session-c', T0 + 1000).mine, false);
        // Une autre fonctionnalité, un autre espace : chacun son bail.
        assert.equal(takeRenewalLease(WS, 'notes', WRITER, 'session-b', T0 + 1000).mine, true);
        assert.equal(takeRenewalLease(WS + 1, 'password', WRITER, 'session-b', T0 + 1000).mine, true);
    });

    it('se prolonge à chaque étape de la session qui le tient, et d’elle seule', () => {
        resetRenewalLeasesForTest();
        takeRenewalLease(WS, 'password', OWNER, 'session-a', T0);
        assert.equal(keepRenewalLease(WS, 'password', 'session-b', T0 + 1000), false);
        assert.equal(keepRenewalLease(WS, 'password', 'session-a', T0 + 4 * 60_000), true);
        assert.equal(renewalLease(WS, 'password', T0 + 8 * 60_000)?.sessionId, 'session-a');
        assert.equal(renewalLease(WS, 'password', T0 + 9 * 60_000), null);
    });

    it('passe à un autre quand l’onglet qui le tenait s’est tu cinq minutes', () => {
        resetRenewalLeasesForTest();
        takeRenewalLease(WS, 'password', OWNER, 'session-a', T0);
        assert.equal(takeRenewalLease(WS, 'password', WRITER, 'session-b', T0 + FIVE_MINUTES - 1).mine, false);
        const taken = takeRenewalLease(WS, 'password', WRITER, 'session-b', T0 + FIVE_MINUTES);
        assert.equal(taken.mine, true);
        assert.equal(taken.lease.userId, WRITER);
        // Revenu trop tard, le premier ne prolonge plus rien.
        assert.equal(keepRenewalLease(WS, 'password', 'session-a', T0 + FIVE_MINUTES + 1), false);
    });

    it('se rend par la session qui le tient', () => {
        resetRenewalLeasesForTest();
        takeRenewalLease(WS, 'password', OWNER, 'session-a', T0);
        releaseRenewalLease(WS, 'password', 'session-b');
        assert.ok(renewalLease(WS, 'password', T0 + 1));
        releaseRenewalLease(WS, 'password', 'session-a');
        assert.equal(renewalLease(WS, 'password', T0 + 1), null);
    });
});

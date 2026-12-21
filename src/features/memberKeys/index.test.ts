import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { FeatureId, WorkspaceRoleRow } from '@deveye/types';
import {
    grantPendingKeys,
    newMemberKey,
    openMemberKeys,
    openSealed,
    renewMemberKey,
    seal,
    toBase64Url,
    type MemberSelf
} from '@deveye/types/crypto';

import type { Database } from '@/db';
import { memoryClientKeys } from '@/db/repos/clientKeys.fake';
import { memoryIdentityKeys } from '@/db/repos/identityKeys.fake';
import { memoryMemberKeys } from '@/db/repos/memberKeys.fake';
import { deviceCrypto } from '@/Services/debug/e2e/device';
import { lostWorkspaceKids } from '@/Services/clientKeys';
import { featureTierKeysOf } from '@/Services/clientTier';
import Encryption from '@/Services/Encryption';
import { releaseRenewalLease, resetRenewalLeasesForTest } from '@/Services/memberKeys';
import { forgetSessionDek, rememberSessionDek } from '@/Services/SecureStore';
import { FeatureError, type FeatureContext } from '../_define';
import { registerModules } from '../_sdk/register';
import {
    memberKeysDisableFeature,
    memberKeysEnableFeature,
    memberKeysExportFeature,
    memberKeysForgetFeature,
    memberKeysGrantFeature,
    memberKeysMineFeature,
    memberKeysPendingFeature,
    memberKeysResealFeature,
    memberKeysRotateBeginFeature,
    memberKeysRotateFinishFeature,
    memberKeysRotatePutFeature,
    memberKeysStaleFeature,
    memberKeysStatusFeature
} from './index';

const VAULT = 'x-memberkeystest' as FeatureId;
const PLAIN = 'x-memberkeysplain' as FeatureId;

const manifest = (id: FeatureId) => ({
    id,
    label: 'Coffre de test',
    description: 'Module de test des clés de membres.',
    icon: 'test',
    category: 'daily' as const,
    notifies: false,
    hasItems: false,
    shareTier: 'never' as const,
    resources: [],
    commands: []
});

// Un module qui se scelle de bout en bout, et un qui ne le déclare pas.
registerModules([
    {
        manifest: { ...manifest(VAULT), clientTier: { memberKeys: true } },
        server: {
            features: [],
            accountExport: {
                tables: { x_memberkeystest_entries: { file: 'entrees.json', where: 'workspace_id = ?', key: ['id'] } }
            },
            clientTier: {
                cells: [{ table: 'x_memberkeystest_entries', column: 'content', label: 'entry', key: ['id'] }]
            }
        }
    },
    { manifest: manifest(PLAIN), server: { features: [] } }
]);

const crypt = new Encryption('a'.repeat(32), 'b'.repeat(32));
const WS = 9;
const OWNER = 1;
const WRITER = 2;
const READER = 3;
const OUTSIDER = 4;

const role = (id: number, access: 'read' | 'write' | null): WorkspaceRoleRow => ({
    id,
    workspace_id: WS,
    name: `Rôle ${id}`,
    color: '',
    position: 0,
    all_features: 0,
    is_default: 0,
    created: 0,
    capabilities: '[]',
    features: JSON.stringify(access ? [{ feature: VAULT, access }] : [])
});

/** Un espace partagé : son propriétaire, un membre qui écrit au coffre, un qui le lit, un qui n'y a pas droit. */
function space() {
    const sealed = memoryMemberKeys(undefined, (userId) => `compte-${userId}`);
    const escrow = memoryClientKeys();
    const identities = memoryIdentityKeys(new Map([[WS, [OWNER, WRITER, READER, OUTSIDER]]]));
    const roles = new Map([
        [10, role(10, 'write')],
        [11, role(11, 'read')],
        [12, role(12, null)]
    ]);
    const members = new Map<number, number | null>([
        [OWNER, null],
        [WRITER, 10],
        [READER, 11],
        [OUTSIDER, 12]
    ]);
    const selves = new Map<number, MemberSelf>();
    const audits: string[] = [];
    const beats: string[][] = [];
    /** Ce que la base compte de cellules sous une clé, par motif. */
    const counts = new Map<string, number>();
    const db = {
        workspaces: {
            findById: async (id: number) => (id === WS ? { id: WS, owner_user_id: OWNER, kind: 'shared' } : null)
        },
        workspaceRoles: {
            listByWorkspace: async () => [...roles.values()],
            memberRoles: async () => [...members].map(([userId, roleId]) => ({ userId, roleId }))
        },
        workspaceMembers: {
            listByWorkspaceIds: async () => [...members.keys()].map((user_id) => ({ user_id, date: 1_700_000_500 }))
        },
        workspaceClientKeys: escrow.workspaceClientKeys,
        memberKeys: sealed.memberKeys,
        userIdentityKeys: identities.userIdentityKeys,
        users: { findByIds: async (ids: number[]) => ids.map((id) => ({ id, username: `compte-${id}` })) },
        queryable: {
            query: async (_sql: string, params: unknown[]) => ({
                rows: [{ n: counts.get(String(params[1])) ?? 0 }],
                rowCount: 0
            })
        },
        transaction: <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => fn(db)
    } as unknown as Database;

    const accessOf = (userId: number): 'read' | 'write' | null => {
        if (userId === OWNER) return 'write';
        const held = members.get(userId);
        const row = held === null || held === undefined ? null : roles.get(held);
        const feature = row ? (JSON.parse(row.features) as { access: 'read' | 'write' }[])[0] : undefined;
        return feature?.access ?? null;
    };

    /** Le contexte d'un membre, dans cet espace ou dans son espace personnel. */
    const as = (userId: number, options: { personal?: boolean; unlocked?: boolean } = {}): FeatureContext => {
        const sessionId = `session-${userId}`;
        if (options.unlocked ?? true) rememberSessionDek(sessionId, userId, Buffer.alloc(32, userId));
        else forgetSessionDek(sessionId);
        const canFeature = (_: FeatureId, access: 'read' | 'write') => {
            const held = accessOf(userId);
            return held === 'write' || (held === 'read' && access === 'read');
        };
        return {
            userId,
            sessionId,
            workspaceId: WS,
            workspace: { id: WS, kind: options.personal ? 'personal' : 'shared', ownerUserId: OWNER },
            db,
            crypt,
            can: () => userId === OWNER,
            canFeature,
            assertFeature: (feature: FeatureId, access: 'read' | 'write') => {
                if (!canFeature(feature, access)) throw new FeatureError('forbidden', 'Accès refusé');
            },
            live: { changed: (_ws: number, topics: string[]) => void beats.push(topics) },
            audit: (entry: { action: string }) => void audits.push(entry.action)
        } as unknown as FeatureContext;
    };

    /** Donne une paire de clés à ces comptes, comme le fait le chiffrement par mot de passe. */
    const identify = async (...userIds: number[]): Promise<void> => {
        for (const userId of userIds) {
            const pair = await deviceCrypto.x25519KeyPair();
            selves.set(userId, { userId, ...pair });
            await identities.userIdentityKeys.insert(userId, toBase64Url(pair.publicKey), 'I1', null);
        }
    };
    const self = (userId: number): MemberSelf => {
        const found = selves.get(userId);
        assert.ok(found, `le compte ${userId} n'a pas de paire de clés`);
        return found;
    };

    /** Le propriétaire active le coffre, comme son navigateur le fait. */
    const enable = async (userId = OWNER) => {
        const { nextKid } = await memberKeysStatusFeature.handler(as(userId), { feature: VAULT });
        const drawn = await newMemberKey(deviceCrypto, { workspaceId: WS, feature: VAULT, kid: nextKid }, self(userId));
        await memberKeysEnableFeature.handler(as(userId), { feature: VAULT, kid: nextKid, sealed: drawn.sealed });
        return { kid: nextKid, ...drawn };
    };

    /** Un détenteur transmet ce qu'il tient à ceux qui attendent, comme son navigateur le fait une fois déverrouillé. */
    const distribute = async (userId: number): Promise<number> => {
        const { pending } = await memberKeysPendingFeature.handler(as(userId), {});
        return grantPendingKeys(deviceCrypto, self(userId), pending, async (slot, copies) => {
            await memberKeysGrantFeature.handler(as(userId), {
                feature: slot.feature as FeatureId,
                kid: slot.kid,
                copies
            });
        });
    };

    /** Le coffre scellé, sa clé aux mains du propriétaire, de celui qui écrit et de celui qui lit. */
    const shared = async () => {
        await identify(OWNER, WRITER, READER);
        const enabled = await enable();
        await distribute(OWNER);
        return enabled;
    };

    /** Tire la clé suivante et la pose, comme le navigateur de qui tient le bail. */
    const rotate = async (userId: number) => {
        const begun = await memberKeysRotateBeginFeature.handler(as(userId), { feature: VAULT });
        assert.equal(begun.step, 'key');
        if (begun.step !== 'key') throw new Error('unreachable');
        const copies = await renewMemberKey(
            deviceCrypto,
            { workspaceId: WS, feature: VAULT, kid: begun.kid },
            self(userId),
            begun.recipients
        );
        return {
            begun,
            copies,
            put: await memberKeysRotatePutFeature.handler(as(userId), { feature: VAULT, kid: begun.kid, copies })
        };
    };

    return {
        db,
        sealed,
        escrow,
        roles,
        members,
        audits,
        beats,
        counts,
        as,
        identify,
        self,
        enable,
        distribute,
        shared,
        rotate
    };
}

const refused = (code: string) => (error: unknown) => error instanceof FeatureError && error.code === code;

afterEach(() => {
    for (const userId of [OWNER, WRITER, READER, OUTSIDER]) forgetSessionDek(`session-${userId}`);
    resetRenewalLeasesForTest();
});

describe('memberKeys.status', () => {
    it('dit d’un coffre non scellé qui pourrait en tenir la clé, et qui peut l’activer', async () => {
        const s = space();
        await s.identify(OWNER, WRITER);
        const status = await memberKeysStatusFeature.handler(s.as(OWNER), { feature: VAULT });

        assert.equal(status.sealed, null);
        assert.deepEqual(status.members, [
            { userId: OWNER, standing: 'waiting' },
            { userId: WRITER, standing: 'waiting' },
            { userId: READER, standing: 'blocked' }
        ]);
        assert.equal(status.canEnable, true);
        assert.equal(status.nextKid, 1);
        // Gérer l'espace ne suffit pas à un membre, ni écrire au coffre : il faut les deux.
        assert.equal((await memberKeysStatusFeature.handler(s.as(WRITER), { feature: VAULT })).canEnable, false);
    });

    it('ne laisse pas activer un compte sans paire de clés', async () => {
        const s = space();
        assert.equal((await memberKeysStatusFeature.handler(s.as(OWNER), { feature: VAULT })).canEnable, false);
    });

    it('se refuse à qui n’ouvre pas la fonctionnalité, dans un espace personnel, et pour un module qui ne le déclare pas', async () => {
        const s = space();
        await assert.rejects(memberKeysStatusFeature.handler(s.as(OUTSIDER), { feature: VAULT }), refused('forbidden'));
        await assert.rejects(
            memberKeysStatusFeature.handler(s.as(OWNER, { personal: true }), { feature: VAULT }),
            refused('validation')
        );
        await assert.rejects(memberKeysStatusFeature.handler(s.as(OWNER), { feature: PLAIN }), refused('validation'));
    });
});

describe('memberKeys.enable', () => {
    it('range la clé scellée pour celui qui l’active, et lui seul', async () => {
        const s = space();
        await s.identify(OWNER, WRITER);
        const { kid, sealed } = await s.enable();

        assert.equal(kid, 1);
        assert.deepEqual(
            s.sealed.features.map((f) => [f.workspace_id, f.feature, f.enabled_by]),
            [[WS, VAULT, OWNER]]
        );
        assert.deepEqual(
            s.sealed.keys.map((k) => [k.feature, k.kid, k.state]),
            [[VAULT, 1, 'current']]
        );
        assert.deepEqual(
            s.sealed.copies.map((c) => [c.user_id, c.sealed, c.sealed_by]),
            [[OWNER, sealed, OWNER]]
        );
        assert.deepEqual(s.audits, ['memberKeys.enable']);
        assert.deepEqual(s.beats, [[VAULT]]);

        const status = await memberKeysStatusFeature.handler(s.as(OWNER), { feature: VAULT });
        assert.equal(status.sealed?.kid, 1);
        assert.equal(status.canEnable, false);
        assert.deepEqual(status.members, [
            { userId: OWNER, standing: 'holder' },
            { userId: WRITER, standing: 'waiting' },
            { userId: READER, standing: 'blocked' }
        ]);
    });

    it('laisse la clé que le serveur garde prendre le rang suivant', async () => {
        const s = space();
        await s.identify(OWNER);
        await s.enable();
        // Compter ce qui reste à resceller fait tirer au serveur la clé de l'espace.
        const status = await memberKeysStatusFeature.handler(s.as(OWNER), { feature: VAULT });
        assert.deepEqual(
            s.escrow.workspaces.map((k) => k.kid),
            [2]
        );
        assert.equal(status.nextKid, 3);
    });

    it('se refuse sans paire de clés, session verrouillée, sous un rang déjà pris, et une seconde fois', async () => {
        const s = space();
        const input = { feature: VAULT, kid: 1, sealed: `M1.${'A'.repeat(123)}` };
        await assert.rejects(memberKeysEnableFeature.handler(s.as(OWNER), input), refused('conflict'));
        await s.identify(OWNER);
        await assert.rejects(
            memberKeysEnableFeature.handler(s.as(OWNER, { unlocked: false }), input),
            refused('locked')
        );
        await assert.rejects(memberKeysEnableFeature.handler(s.as(OWNER), { ...input, kid: 4 }), refused('conflict'));
        assert.equal(s.sealed.features.length, 0);

        await s.enable();
        await assert.rejects(memberKeysEnableFeature.handler(s.as(OWNER), { ...input, kid: 2 }), refused('conflict'));
        assert.equal(s.sealed.keys.length, 1);
    });

    it('se refuse à qui n’écrit pas au coffre, et pour un module qui ne le déclare pas', async () => {
        const s = space();
        await s.identify(OWNER, READER);
        const input = { feature: VAULT, kid: 1, sealed: `M1.${'A'.repeat(123)}` };
        await assert.rejects(memberKeysEnableFeature.handler(s.as(READER), input), refused('forbidden'));
        await assert.rejects(
            memberKeysEnableFeature.handler(s.as(OWNER), { ...input, feature: PLAIN }),
            refused('validation')
        );
    });
});

describe('memberKeys.mine', () => {
    it('remet son exemplaire au détenteur, rien à qui attend, et tait le coffre à qui n’y a pas droit', async () => {
        const s = space();
        await s.identify(OWNER, WRITER);
        const { sealed } = await s.enable();

        const owner = await memberKeysMineFeature.handler(s.as(OWNER), {});
        assert.equal(owner.userId, OWNER);
        assert.deepEqual(owner.features, [
            {
                feature: VAULT,
                current: 1,
                copies: [
                    {
                        kid: 1,
                        state: 'current',
                        sealed,
                        senderKey: toBase64Url(s.self(OWNER).publicKey),
                        sealedBy: OWNER
                    }
                ],
                holders: [OWNER],
                since: null,
                stale: 0,
                escrowed: 0,
                renewalDue: null,
                renewing: null,
                canRenew: true,
                unsealing: false
            }
        ]);

        const [waiting] = (await memberKeysMineFeature.handler(s.as(WRITER), {})).features;
        assert.deepEqual(waiting.copies, []);
        assert.deepEqual(waiting.holders, [OWNER]);
        // Il attend depuis qu'il est membre, pas depuis l'activation qui l'a précédé.
        assert.equal(waiting.since, 1_700_000_500);

        assert.deepEqual((await memberKeysMineFeature.handler(s.as(OUTSIDER), {})).features, []);
        assert.deepEqual((await memberKeysMineFeature.handler(s.as(OWNER, { personal: true }), {})).features, []);
        // Sans paire de clés, personne ne peut sceller pour lui : son navigateur le lui dit.
        assert.equal((await memberKeysMineFeature.handler(s.as(WRITER), {})).identity, true);
        assert.equal((await memberKeysMineFeature.handler(s.as(READER), {})).identity, false);
    });

    it('compte ce qui reste sous la clé que le serveur garde', async () => {
        const s = space();
        await s.identify(OWNER);
        await s.enable();
        await memberKeysMineFeature.handler(s.as(OWNER), {});
        s.counts.set('S1.2.%', 3);
        const [mine] = (await memberKeysMineFeature.handler(s.as(OWNER), {})).features;
        assert.deepEqual([mine.stale, mine.escrowed], [3, 3]);
        const { sealed } = await memberKeysStatusFeature.handler(s.as(OWNER), { feature: VAULT });
        assert.deepEqual([sealed?.stale, sealed?.escrowed], [3, 3]);
    });
});

describe('memberKeys.pending et memberKeys.grant', () => {
    it('font passer la clé d’un détenteur à ceux qui attendent, qui l’ouvrent et la transmettent à leur tour', async () => {
        const s = space();
        await s.identify(OWNER, WRITER);
        const { key } = await s.enable();
        const cell = await seal(deviceCrypto, key, 1, 'un secret du coffre');

        const { pending } = await memberKeysPendingFeature.handler(s.as(OWNER), {});
        assert.deepEqual(
            pending.map((p) => [p.workspaceId, p.feature, p.kid, p.waiting.map((w) => w.userId)]),
            [[WS, VAULT, 1, [WRITER]]]
        );
        assert.equal(await s.distribute(OWNER), 1);
        assert.deepEqual((await memberKeysPendingFeature.handler(s.as(OWNER), {})).pending, []);
        assert.deepEqual(s.audits, ['memberKeys.enable', 'memberKeys.grant']);

        const [mine] = (await memberKeysMineFeature.handler(s.as(WRITER), {})).features;
        assert.deepEqual(mine.holders, [OWNER, WRITER]);
        assert.equal(mine.since, null);
        const opened = await openMemberKeys(
            deviceCrypto,
            { workspaceId: WS, feature: VAULT },
            s.self(WRITER),
            mine.copies
        );
        assert.equal(await openSealed(deviceCrypto, (kid) => opened.get(kid) ?? null, cell), 'un secret du coffre');

        // Un membre qui reçoit sa paire de clés plus tard est servi par n'importe quel détenteur.
        await s.identify(READER);
        assert.equal(await s.distribute(WRITER), 1);
        const [later] = (await memberKeysMineFeature.handler(s.as(READER), {})).features;
        assert.deepEqual(
            later.copies.map((c) => [c.sealedBy, c.senderKey]),
            [[WRITER, toBase64Url(s.self(WRITER).publicKey)]]
        );
        const read = await openMemberKeys(
            deviceCrypto,
            { workspaceId: WS, feature: VAULT },
            s.self(READER),
            later.copies
        );
        assert.equal(await openSealed(deviceCrypto, (kid) => read.get(kid) ?? null, cell), 'un secret du coffre');
    });

    it('nomment au détenteur tous ceux qui ouvrent le coffre, servis ou non, pour qu’il retienne leur clé', async () => {
        const s = space();
        await s.identify(OWNER, WRITER, READER, OUTSIDER);
        await s.enable();
        const before = await memberKeysPendingFeature.handler(s.as(OWNER), {});
        assert.deepEqual(before.members, [
            { userId: WRITER, publicKey: toBase64Url(s.self(WRITER).publicKey) },
            { userId: READER, publicKey: toBase64Url(s.self(READER).publicKey) }
        ]);
        // Qui ne détient rien n'a personne pour qui sceller.
        assert.deepEqual((await memberKeysPendingFeature.handler(s.as(WRITER), {})).members, []);

        await s.distribute(OWNER);
        const after = await memberKeysPendingFeature.handler(s.as(OWNER), {});
        assert.deepEqual(after.pending, []);
        assert.deepEqual(after.members, before.members);
    });

    it('ne rangent rien pour qui n’attend pas : sans droit, sans paire de clés, ou déjà servi', async () => {
        const s = space();
        await s.identify(OWNER, WRITER, OUTSIDER);
        await s.enable();
        await s.distribute(OWNER);
        const sealed = `M1.${'A'.repeat(123)}`;
        const { granted } = await memberKeysGrantFeature.handler(s.as(OWNER), {
            feature: VAULT,
            kid: 1,
            copies: [WRITER, READER, OUTSIDER, 99].map((userId) => ({ userId, sealed }))
        });
        assert.equal(granted, 0);
        assert.deepEqual(
            s.sealed.copies.map((c) => c.user_id),
            [OWNER, WRITER]
        );
    });

    it('se refusent à qui ne détient pas la clé, sous un rang qui n’est plus le courant, et session verrouillée', async () => {
        const s = space();
        await s.identify(OWNER, WRITER);
        await s.enable();
        const copies = [{ userId: WRITER, sealed: `M1.${'A'.repeat(123)}` }];
        await assert.rejects(
            memberKeysGrantFeature.handler(s.as(WRITER), { feature: VAULT, kid: 1, copies }),
            refused('forbidden')
        );
        await assert.rejects(
            memberKeysGrantFeature.handler(s.as(OWNER), { feature: VAULT, kid: 2, copies }),
            refused('conflict')
        );
        await assert.rejects(
            memberKeysGrantFeature.handler(s.as(OWNER, { unlocked: false }), { feature: VAULT, kid: 1, copies }),
            refused('locked')
        );
        assert.deepEqual((await memberKeysPendingFeature.handler(s.as(WRITER), {})).pending, []);
        assert.equal(s.sealed.copies.length, 1);
    });
});

describe('un droit qui se perd', () => {
    it('retire l’exemplaire du membre à la lecture suivante, et note la clé à renouveler', async () => {
        const s = space();
        await s.identify(OWNER, WRITER);
        await s.enable();
        await s.distribute(OWNER);
        s.members.set(WRITER, 12);

        assert.deepEqual((await memberKeysMineFeature.handler(s.as(WRITER), {})).features, []);
        assert.deepEqual(
            s.sealed.copies.map((c) => c.user_id),
            [OWNER]
        );
        const status = await memberKeysStatusFeature.handler(s.as(OWNER), { feature: VAULT });
        assert.ok(status.sealed?.renewalDue);
        assert.deepEqual(
            status.sealed.departed.map((d) => [d.userId, d.username]),
            [[WRITER, `compte-${WRITER}`]]
        );
        assert.equal(status.sealed.renewed, null);
        assert.equal(status.canRenew, true);
        assert.deepEqual(status.members, [
            { userId: OWNER, standing: 'holder' },
            { userId: READER, standing: 'blocked' }
        ]);
    });

    it('n’est plus à renouveler quand le droit est rendu avant', async () => {
        const s = space();
        await s.identify(OWNER, WRITER);
        await s.enable();
        await s.distribute(OWNER);
        s.members.set(WRITER, 12);
        await memberKeysMineFeature.handler(s.as(OWNER), {});
        s.members.set(WRITER, 10);
        const status = await memberKeysStatusFeature.handler(s.as(OWNER), { feature: VAULT });
        assert.equal(status.sealed?.renewalDue, null);
        assert.deepEqual(status.members[1], { userId: WRITER, standing: 'waiting' });
    });
});

describe('le renouvellement de la clé', () => {
    const begin = (s: ReturnType<typeof space>, userId: number, options?: { unlocked?: boolean }) =>
        memberKeysRotateBeginFeature.handler(s.as(userId, options), { feature: VAULT });
    const finish = (s: ReturnType<typeof space>, userId: number) =>
        memberKeysRotateFinishFeature.handler(s.as(userId), { feature: VAULT });

    it('n’a rien à faire tant que personne n’est parti et que tout est sous la clé courante', async () => {
        const s = space();
        await s.shared();
        assert.deepEqual(await begin(s, OWNER), { step: 'idle' });
        const [mine] = (await memberKeysMineFeature.handler(s.as(OWNER), {})).features;
        assert.equal(mine.renewing, null);
        assert.deepEqual((await memberKeysPendingFeature.handler(s.as(OWNER), {})).renewals, []);
    });

    it('revient à ceux qui détiennent la clé et peuvent écrire, session déverrouillée', async () => {
        const s = space();
        await s.shared();
        s.members.set(OUTSIDER, 10);
        await assert.rejects(begin(s, READER), refused('forbidden'));
        await assert.rejects(begin(s, OUTSIDER), refused('forbidden'));
        await assert.rejects(begin(s, OWNER, { unlocked: false }), refused('locked'));
        assert.equal((await memberKeysMineFeature.handler(s.as(READER), {})).features[0].canRenew, false);
        assert.equal((await memberKeysMineFeature.handler(s.as(WRITER), {})).features[0].canRenew, true);
        assert.equal((await memberKeysStatusFeature.handler(s.as(READER), { feature: VAULT })).canRenew, false);
    });

    it('s’annonce aux appareils des détenteurs qui écrivent, où qu’ils soient, et à eux seuls', async () => {
        const s = space();
        await s.shared();
        s.members.set(READER, 12);
        // Le lecteur parti, celui qui reste en lecture seule ne renouvelle rien.
        s.roles.set(10, role(10, 'read'));
        const owner = await memberKeysPendingFeature.handler(s.as(OWNER, { personal: true }), {});
        assert.deepEqual(
            owner.renewals.map((r) => [r.workspaceId, r.feature, r.stale, r.renewalDue !== null, r.renewing]),
            [[WS, VAULT, 0, true, null]]
        );
        assert.deepEqual((await memberKeysPendingFeature.handler(s.as(WRITER), {})).renewals, []);
    });

    it('donne le bail au premier, et la clé suivante à sceller pour ceux qui ouvrent encore le coffre', async () => {
        const s = space();
        await s.shared();
        s.members.set(READER, 12);

        const begun = await begin(s, OWNER);
        assert.equal(begun.step, 'key');
        if (begun.step !== 'key') return;
        assert.equal(begun.kid, 3);
        assert.deepEqual(begun.recipients, [{ userId: WRITER, publicKey: toBase64Url(s.self(WRITER).publicKey) }]);
        assert.equal(begun.lease.userId, OWNER);

        const other = await begin(s, WRITER);
        assert.equal(other.step, 'busy');
        if (other.step === 'busy') assert.deepEqual(other.lease, begun.lease);
        const [mine] = (await memberKeysMineFeature.handler(s.as(WRITER), {})).features;
        assert.deepEqual(mine.renewing, begun.lease);
        // Tant que le bail court, l'appareil d'un autre détenteur sait jusqu'à quand attendre.
        assert.deepEqual(
            (await memberKeysPendingFeature.handler(s.as(WRITER), {})).renewals.map((r) => r.renewing),
            [begun.lease]
        );
        // Le même appareil qui redemande garde son bail et sa place.
        assert.equal((await begin(s, OWNER)).step, 'key');
    });

    it('pose la clé suivante : elle devient la courante, celle d’avant ne sert plus qu’à relire', async () => {
        const s = space();
        const before = await s.shared();
        const cell = await seal(deviceCrypto, before.key, 1, 'scellé avant le départ');
        s.members.set(READER, 12);
        const { put, copies } = await s.rotate(OWNER);

        assert.deepEqual(put, { kid: 3, holders: 2 });
        assert.deepEqual(
            s.sealed.keys.map((k) => [k.kid, k.state]),
            [
                [1, 'retiring'],
                [3, 'current']
            ]
        );
        assert.deepEqual(
            copies.map((c) => c.userId),
            [OWNER, WRITER]
        );
        assert.ok(s.audits.includes('memberKeys.rotate'));
        assert.deepEqual(s.beats.at(-1), [VAULT]);

        const status = await memberKeysStatusFeature.handler(s.as(OWNER), { feature: VAULT });
        assert.equal(status.sealed?.kid, 3);
        assert.equal(status.sealed.renewalDue, null);
        assert.deepEqual(status.sealed.departed, []);
        assert.deepEqual(
            status.sealed.renewed?.departed.map((d) => [d.userId, d.username]),
            [[READER, `compte-${READER}`]]
        );
        assert.deepEqual(status.members, [
            { userId: OWNER, standing: 'holder' },
            { userId: WRITER, standing: 'holder' }
        ]);

        // Celui qui reste ouvre la nouvelle clé, et relit encore sous l'ancienne ce qui attend.
        const [mine] = (await memberKeysMineFeature.handler(s.as(WRITER), {})).features;
        assert.deepEqual(
            mine.copies.map((c) => [c.kid, c.state]),
            [
                [1, 'retiring'],
                [3, 'current']
            ]
        );
        const opened = await openMemberKeys(
            deviceCrypto,
            { workspaceId: WS, feature: VAULT },
            s.self(WRITER),
            mine.copies
        );
        assert.equal(await openSealed(deviceCrypto, (kid) => opened.get(kid) ?? null, cell), 'scellé avant le départ');
        assert.ok(opened.has(3));
        // Celui qui est parti n'a plus rien dans la base.
        assert.equal(
            s.sealed.copies.some((c) => c.user_id === READER),
            false
        );
    });

    it('ne range d’exemplaire que pour qui ouvre encore le coffre et a une paire de clés', async () => {
        const s = space();
        await s.shared();
        s.members.set(READER, 12);
        const begun = await begin(s, OWNER);
        assert.equal(begun.step, 'key');
        if (begun.step !== 'key') return;
        const [own] = await renewMemberKey(
            deviceCrypto,
            { workspaceId: WS, feature: VAULT, kid: begun.kid },
            s.self(OWNER),
            []
        );
        const { holders } = await memberKeysRotatePutFeature.handler(s.as(OWNER), {
            feature: VAULT,
            kid: begun.kid,
            copies: [own, ...[READER, OUTSIDER, 99].map((userId) => ({ userId, sealed: own.sealed }))]
        });
        assert.equal(holders, 1);
        // Celui qu'on n'a pas servi attend la clé, comme un nouveau venu.
        const status = await memberKeysStatusFeature.handler(s.as(OWNER), { feature: VAULT });
        assert.deepEqual(status.members, [
            { userId: OWNER, standing: 'holder' },
            { userId: WRITER, standing: 'waiting' }
        ]);
        assert.equal(await s.distribute(OWNER), 1);
    });

    it('se refuse sans le bail, sous un rang qui n’est pas le suivant, sans l’exemplaire de son auteur, session verrouillée', async () => {
        const s = space();
        await s.shared();
        s.members.set(READER, 12);
        const sealed = `M1.${'A'.repeat(123)}`;
        const copies = [{ userId: OWNER, sealed }];
        await assert.rejects(
            memberKeysRotatePutFeature.handler(s.as(OWNER), { feature: VAULT, kid: 3, copies }),
            refused('conflict')
        );
        await begin(s, OWNER);
        await assert.rejects(
            memberKeysRotatePutFeature.handler(s.as(WRITER), { feature: VAULT, kid: 3, copies }),
            refused('conflict')
        );
        await assert.rejects(
            memberKeysRotatePutFeature.handler(s.as(OWNER), { feature: VAULT, kid: 4, copies }),
            refused('conflict')
        );
        await assert.rejects(
            memberKeysRotatePutFeature.handler(s.as(OWNER), {
                feature: VAULT,
                kid: 3,
                copies: [{ userId: WRITER, sealed }]
            }),
            refused('validation')
        );
        await assert.rejects(
            memberKeysRotatePutFeature.handler(s.as(OWNER, { unlocked: false }), { feature: VAULT, kid: 3, copies }),
            refused('locked')
        );
        assert.deepEqual(
            s.sealed.keys.map((k) => [k.kid, k.state]),
            [[1, 'current']]
        );
    });

    it('garde la clé d’avant tant qu’une cellule reste dessous, et la retire avec ses exemplaires ensuite', async () => {
        const s = space();
        await s.shared();
        s.members.set(READER, 12);
        await s.rotate(OWNER);
        s.counts.set('S1.1.%', 2);

        const [mine] = (await memberKeysMineFeature.handler(s.as(OWNER), {})).features;
        // Sous une clé de membres en retrait : le serveur ne sait pas les lire.
        assert.deepEqual([mine.stale, mine.escrowed], [2, 0]);
        assert.equal((await begin(s, OWNER)).step, 'cells');
        assert.deepEqual(await finish(s, OWNER), { done: false, stale: 2 });
        assert.equal(s.sealed.keys.length, 2);
        // Le bail rendu, un autre détenteur s'y met.
        const renewals = (await memberKeysPendingFeature.handler(s.as(WRITER), {})).renewals;
        assert.deepEqual(
            renewals.map((r) => [r.feature, r.stale, r.renewalDue]),
            [[VAULT, 2, null]]
        );

        s.counts.set('S1.1.%', 0);
        assert.equal((await begin(s, WRITER)).step, 'cells');
        assert.deepEqual(await finish(s, WRITER), { done: true, stale: 0 });
        assert.deepEqual(
            s.sealed.keys.map((k) => [k.kid, k.state]),
            [[3, 'current']]
        );
        assert.deepEqual(s.sealed.copies.map((c) => c.user_id).sort(), [OWNER, WRITER]);
        assert.ok(s.audits.includes('memberKeys.retire'));
        assert.deepEqual(await begin(s, OWNER), { step: 'idle' });
        // Le rang de la clé retirée ne se redonne pas.
        assert.equal((await memberKeysStatusFeature.handler(s.as(OWNER), { feature: VAULT })).nextKid, 4);
    });

    it('passe à un autre détenteur quand l’appareil qui tenait le bail s’est arrêté en chemin', async () => {
        const s = space();
        await s.shared();
        s.members.set(READER, 12);
        await s.rotate(OWNER);
        s.counts.set('S1.1.%', 2);
        assert.equal((await begin(s, WRITER)).step, 'busy');
        await assert.rejects(memberKeysStaleFeature.handler(s.as(WRITER), { feature: VAULT }), refused('conflict'));
        await assert.rejects(finish(s, WRITER), refused('conflict'));

        // Cinq minutes sans nouvelle de l'onglet du propriétaire.
        releaseRenewalLease(WS, VAULT);
        assert.equal((await begin(s, WRITER)).step, 'cells');
        // Revenu trop tard, il ne rescelle plus rien et ne retire aucune clé.
        await assert.rejects(memberKeysStaleFeature.handler(s.as(OWNER), { feature: VAULT }), refused('conflict'));
        await assert.rejects(
            memberKeysResealFeature.handler(s.as(OWNER), { feature: VAULT, ticket: 'x', cells: [] }),
            refused('conflict')
        );
        await assert.rejects(finish(s, OWNER), refused('conflict'));
        assert.equal((await begin(s, OWNER)).step, 'busy');
    });

    it('se refait après un départ survenu en cours de route, sans attendre que tout soit rescellé', async () => {
        const s = space();
        await s.shared();
        s.members.set(READER, 12);
        await s.rotate(OWNER);
        s.counts.set('S1.1.%', 1);
        await finish(s, OWNER);
        s.members.set(WRITER, 12);

        const { put } = await s.rotate(OWNER);
        assert.equal(put.kid, 4);
        assert.deepEqual(
            s.sealed.keys.map((k) => [k.kid, k.state]),
            [
                [1, 'retiring'],
                [3, 'retiring'],
                [4, 'current']
            ]
        );
        // Une clé d'avant sous laquelle il ne reste rien part, l'autre attend.
        assert.deepEqual(await finish(s, OWNER), { done: false, stale: 1 });
        assert.deepEqual(
            s.sealed.keys.map((k) => k.kid),
            [1, 4]
        );
        const status = await memberKeysStatusFeature.handler(s.as(OWNER), { feature: VAULT });
        assert.deepEqual(
            status.sealed?.renewed?.departed.map((d) => d.userId),
            [WRITER]
        );
    });
});

describe('le dernier détenteur qui perd son droit', () => {
    /** Le coffre scellé par le seul membre qui a une paire de clés, écarté ensuite. */
    const stranded = async () => {
        const s = space();
        await s.identify(WRITER);
        await s.enable(WRITER);
        s.members.set(WRITER, 12);
        return s;
    };

    it('garde son exemplaire, que plus personne d’autre ne tient, et le dit à qui gère l’espace', async () => {
        const s = await stranded();
        const status = await memberKeysStatusFeature.handler(s.as(OWNER), { feature: VAULT });
        assert.deepEqual(
            s.sealed.copies.map((c) => c.user_id),
            [WRITER]
        );
        assert.deepEqual(status.sealed?.stranded, [{ userId: WRITER, username: `compte-${WRITER}` }]);
        assert.deepEqual(
            status.members.map((m) => m.standing),
            ['blocked', 'blocked']
        );
        assert.deepEqual([status.canForget, status.canDisable, status.canRenew], [true, false, false]);
        // Écarté, il ne reçoit plus rien du coffre.
        assert.deepEqual((await memberKeysMineFeature.handler(s.as(WRITER), {})).features, []);
        // Son départ n'est noté qu'une fois, quel que soit le nombre de lectures.
        assert.equal(s.sealed.departures.length, 1);
    });

    it('le retrouve quand le droit lui est rendu, sans clé à renouveler', async () => {
        const s = await stranded();
        await memberKeysStatusFeature.handler(s.as(OWNER), { feature: VAULT });
        s.members.set(WRITER, 10);

        const status = await memberKeysStatusFeature.handler(s.as(OWNER), { feature: VAULT });
        assert.deepEqual(status.sealed?.stranded, []);
        assert.equal(status.sealed?.renewalDue, null);
        assert.equal(status.canForget, false);
        assert.deepEqual(status.members[1], { userId: WRITER, standing: 'holder' });
        const [mine] = (await memberKeysMineFeature.handler(s.as(WRITER), {})).features;
        assert.equal(mine.copies.length, 1);
    });

    it('ne garde rien à qui part quand un autre membre détient encore la clé', async () => {
        const s = space();
        await s.shared();
        s.members.set(WRITER, 12);
        s.members.set(READER, 12);
        const status = await memberKeysStatusFeature.handler(s.as(OWNER), { feature: VAULT });
        assert.deepEqual(
            s.sealed.copies.map((c) => c.user_id),
            [OWNER]
        );
        assert.deepEqual(status.sealed?.stranded, []);
        assert.equal(status.canForget, false);
    });
});

describe('memberKeys.forget', () => {
    const forget = (s: ReturnType<typeof space>, userId: number, feature = VAULT) =>
        memberKeysForgetFeature.handler(s.as(userId), { feature });

    it('se refuse tant qu’un membre détient la clé, à qui n’écrit pas au coffre, et sans rien de scellé', async () => {
        const s = space();
        await assert.rejects(forget(s, OWNER), refused('conflict'));
        await s.shared();
        await assert.rejects(forget(s, OWNER), refused('conflict'));
        await assert.rejects(forget(s, READER), refused('forbidden'));
        await assert.rejects(forget(s, OWNER, PLAIN), refused('validation'));
        assert.equal(s.sealed.features.length, 1);
    });

    it('abandonne la clé que plus personne ne détient : le coffre revient sous la clé de l’espace, son rang est perdu', async () => {
        const s = space();
        await s.identify(OWNER);
        await s.enable();
        // Mot de passe oublié sans code de récupération : la paire du seul détenteur est partie, ses exemplaires avec.
        await s.sealed.memberKeys.removeCopiesOfUser(OWNER);
        s.counts.set('S1.1.%', 4);
        const before = await memberKeysStatusFeature.handler(s.as(OWNER), { feature: VAULT });
        assert.deepEqual([before.canForget, before.canDisable, before.sealed?.stranded], [true, false, []]);

        assert.deepEqual(await forget(s, OWNER), { lost: 4 });
        assert.deepEqual([s.sealed.features, s.sealed.keys, s.sealed.copies], [[], [], []]);
        assert.deepEqual(await lostWorkspaceKids(s.db, WS), [1]);
        assert.ok(s.audits.includes('memberKeys.forget'));
        assert.ok(s.beats.some((topics) => topics.includes(VAULT)));

        const after = await memberKeysStatusFeature.handler(s.as(OWNER), { feature: VAULT });
        assert.equal(after.sealed, null);
        assert.equal(after.canEnable, true);
        // Le rang de la clé abandonnée, ni celui de la clé de l'espace, ne se redonnent.
        assert.equal(after.nextKid, 3);
        const keys = await featureTierKeysOf(s.db, crypt, { id: WS, kind: 'shared', ownerUserId: OWNER }, VAULT);
        assert.deepEqual([keys.current, [...keys.kids]], [2, [2]]);
    });

    it('emporte aussi l’exemplaire gardé à un membre écarté', async () => {
        const s = space();
        await s.identify(WRITER);
        await s.enable(WRITER);
        s.members.set(WRITER, 12);
        assert.deepEqual(await forget(s, OWNER), { lost: 0 });
        assert.deepEqual([s.sealed.copies, s.sealed.departures], [[], []]);
    });
});

describe('memberKeys.disable', () => {
    const disable = (s: ReturnType<typeof space>, userId: number, options?: { unlocked?: boolean }) =>
        memberKeysDisableFeature.handler(s.as(userId, options), { feature: VAULT });
    const scope = { id: WS, kind: 'shared' as const, ownerUserId: OWNER };

    it('se refuse à un lecteur, à qui ne détient pas la clé, session verrouillée, et une seconde fois', async () => {
        const s = space();
        await s.identify(OWNER, WRITER, READER);
        await s.enable();
        await assert.rejects(disable(s, READER), refused('forbidden'));
        await assert.rejects(disable(s, WRITER), refused('forbidden'));
        await assert.rejects(disable(s, OWNER, { unlocked: false }), refused('locked'));
        await disable(s, OWNER);
        await assert.rejects(disable(s, OWNER), refused('conflict'));
        assert.deepEqual(
            s.audits.filter((a) => a.startsWith('memberKeys.disable')),
            ['memberKeys.disableBegin']
        );
    });

    it('met la clé des membres en retrait : on ne scelle plus que sous celle de l’espace', async () => {
        const s = space();
        await s.shared();
        const { unsealing } = await disable(s, OWNER);
        assert.deepEqual(
            s.sealed.keys.map((k) => [k.kid, k.state]),
            [[1, 'retiring']]
        );

        const keys = await featureTierKeysOf(s.db, crypt, scope, VAULT);
        assert.equal(keys.current, 2);
        assert.deepEqual([[...keys.kids].sort(), [...keys.held.keys()]], [[1, 2], [2]]);

        // Chaque détenteur garde son exemplaire, qui ne fait plus que relire.
        const [mine] = (await memberKeysMineFeature.handler(s.as(WRITER), {})).features;
        assert.equal(mine.unsealing, true);
        assert.deepEqual(
            mine.copies.map((c) => [c.kid, c.state]),
            [[1, 'retiring']]
        );
        const status = await memberKeysStatusFeature.handler(s.as(OWNER), { feature: VAULT });
        assert.equal(status.sealed?.unsealing, unsealing);
        assert.deepEqual([status.canDisable, status.canRenew, status.canForget], [false, true, false]);
        assert.deepEqual(
            status.members.map((m) => m.standing),
            ['holder', 'holder', 'holder']
        );
    });

    it('ne tire plus de clé : la passe sort ce qui reste sous celle des membres, puis la retire', async () => {
        const s = space();
        await s.shared();
        await disable(s, OWNER);
        s.counts.set('S1.1.%', 2);
        // Un départ n'appelle plus de clé neuve : celle-ci s'en va.
        s.members.set(READER, 12);

        assert.equal((await memberKeysRotateBeginFeature.handler(s.as(WRITER), { feature: VAULT })).step, 'cells');
        await assert.rejects(
            memberKeysRotatePutFeature.handler(s.as(WRITER), {
                feature: VAULT,
                kid: 3,
                copies: [{ userId: WRITER, sealed: `M1.${'A'.repeat(123)}` }]
            }),
            refused('conflict')
        );
        assert.deepEqual(await memberKeysRotateFinishFeature.handler(s.as(WRITER), { feature: VAULT }), {
            done: false,
            stale: 2
        });
        assert.equal(s.sealed.features.length, 1);
        // Le bail rendu, un autre détenteur qui écrit s'y met.
        assert.deepEqual(
            (await memberKeysPendingFeature.handler(s.as(OWNER), {})).renewals.map((r) => [r.feature, r.stale]),
            [[VAULT, 2]]
        );

        s.counts.set('S1.1.%', 0);
        assert.equal((await memberKeysRotateBeginFeature.handler(s.as(OWNER), { feature: VAULT })).step, 'cells');
        assert.deepEqual(await memberKeysRotateFinishFeature.handler(s.as(OWNER), { feature: VAULT }), {
            done: true,
            stale: 0
        });
        assert.deepEqual([s.sealed.features, s.sealed.keys, s.sealed.copies, s.sealed.departures], [[], [], [], []]);
        assert.deepEqual(
            s.sealed.spent.map((k) => [k.kid, k.lost]),
            [[1, false]]
        );
        assert.deepEqual(await lostWorkspaceKids(s.db, WS), []);
        assert.ok(s.audits.includes('memberKeys.disable'));

        // Le coffre se rouvre à ceux qui en ont le droit, sous la clé que le serveur garde.
        const status = await memberKeysStatusFeature.handler(s.as(OWNER), { feature: VAULT });
        assert.deepEqual([status.sealed, status.nextKid], [null, 3]);
        assert.equal((await featureTierKeysOf(s.db, crypt, scope, VAULT)).current, 2);
        assert.deepEqual((await memberKeysMineFeature.handler(s.as(WRITER), {})).features, []);
    });
});

describe('memberKeys.stale et memberKeys.reseal', () => {
    it('se refusent à un lecteur, à qui ne détient pas la clé, sans le bail, et tant que rien n’est scellé', async () => {
        const s = space();
        await s.identify(OWNER, WRITER, READER);
        const reseal = { feature: VAULT, ticket: 'x', cells: [] };
        await assert.rejects(memberKeysStaleFeature.handler(s.as(OWNER), { feature: VAULT }), refused('conflict'));
        await assert.rejects(memberKeysResealFeature.handler(s.as(OWNER), reseal), refused('conflict'));

        await s.enable();
        await assert.rejects(memberKeysStaleFeature.handler(s.as(READER), { feature: VAULT }), refused('forbidden'));
        await assert.rejects(memberKeysResealFeature.handler(s.as(READER), reseal), refused('forbidden'));
        await assert.rejects(memberKeysStaleFeature.handler(s.as(WRITER), { feature: VAULT }), refused('forbidden'));
        await assert.rejects(memberKeysResealFeature.handler(s.as(WRITER), reseal), refused('forbidden'));
        await assert.rejects(
            memberKeysStaleFeature.handler(s.as(OWNER, { unlocked: false }), { feature: VAULT }),
            refused('locked')
        );
        // Détenteur, déverrouillé, en écriture : il lui manque d'avoir pris le bail.
        await assert.rejects(memberKeysStaleFeature.handler(s.as(OWNER), { feature: VAULT }), refused('conflict'));
        await assert.rejects(memberKeysResealFeature.handler(s.as(OWNER), reseal), refused('conflict'));
    });

    it('s’ouvrent à qui a pris le bail pour passer sous la clé des membres ce que le serveur garde encore', async () => {
        const s = space();
        await s.identify(OWNER);
        await s.enable();
        await memberKeysMineFeature.handler(s.as(OWNER), {});
        s.counts.set('S1.2.%', 3);
        const begun = await memberKeysRotateBeginFeature.handler(s.as(OWNER), { feature: VAULT });
        assert.equal(begun.step, 'cells');
        // La fausse base ne rend aucune ligne à parcourir : la page est vide, pas refusée.
        const page = await memberKeysStaleFeature.handler(s.as(OWNER), { feature: VAULT });
        assert.deepEqual([page.cells, page.next], [[], null]);
    });
});

describe('memberKeys.export', () => {
    const OTHER = 12;
    const FILE = 'Coffre de test/entrees.json';

    /** Ce que la base rend à l'export : les espaces que chaque compte possède, et les lignes du coffre de chaque espace. */
    function stored(s: ReturnType<typeof space>) {
        const owned = new Map<number, { id: number; kind: 'personal' | 'shared'; name: string }[]>();
        const entries = new Map<number, { id: number; content: string }[]>();
        (s.db as unknown as { queryable: unknown }).queryable = {
            query: async (sql: string, params: unknown[]) => {
                if (sql.includes('FROM workspaces')) return { rows: owned.get(Number(params[0])) ?? [], rowCount: 0 };
                const [workspaceId, , last] = params as [number, string, number | undefined];
                const rows = (entries.get(workspaceId) ?? []).filter((row) => last === undefined || row.id > last);
                return { rows: rows.slice(0, 100), rowCount: 0 };
            }
        };
        return { owned, entries };
    }

    it('rend au propriétaire ce que le serveur ne sait pas ouvrir, sous le dossier de l’espace dans l’archive, avec ses exemplaires', async () => {
        const s = space();
        const { kid, key } = await s.shared();
        const { owned, entries } = stored(s);
        owned.set(OWNER, [
            { id: 5, kind: 'personal', name: 'Perso' },
            { id: 7, kind: 'shared', name: 'Équipe' },
            { id: WS, kind: 'shared', name: 'Équipe' }
        ]);
        const scope = { id: WS, kind: 'shared' as const, ownerUserId: OWNER };
        const [[heldKid, heldKey]] = [...(await featureTierKeysOf(s.db, crypt, scope, VAULT)).held];
        entries.set(WS, [
            { id: 1, content: await seal(deviceCrypto, key, kid, 'un') },
            // Sous la clé de l'espace : le serveur l'ouvre, l'archive la porte déjà.
            { id: 2, content: await seal(deviceCrypto, heldKey, heldKid, 'deux') },
            { id: 3, content: await seal(deviceCrypto, key, kid, 'trois') }
        ]);

        const page = await memberKeysExportFeature.handler(s.as(OWNER, { personal: true }), {});
        assert.deepEqual(
            [page.sealed?.workspaceId, page.sealed?.feature, page.next],
            [WS, VAULT, null],
            'le seul espace scellé, sans page suivante'
        );
        assert.deepEqual(
            page.cells.map((cell) => [cell.path, cell.key, cell.column, cell.feature, cell.label]),
            [
                [`Espaces/Équipe (2)/${FILE}`, { id: 1 }, 'content', VAULT, 'entry'],
                [`Espaces/Équipe (2)/${FILE}`, { id: 3 }, 'content', VAULT, 'entry']
            ]
        );
        const opened = await openMemberKeys(
            deviceCrypto,
            { workspaceId: WS, feature: VAULT },
            s.self(OWNER),
            page.sealed?.copies ?? []
        );
        assert.equal(await openSealed(deviceCrypto, (id) => opened.get(id) ?? null, page.cells[1].sealed), 'trois');
    });

    it('enchaîne les espaces, et reprend le coffre d’un espace là où sa page s’est arrêtée', async () => {
        const s = space();
        const { kid, key } = await s.shared();
        const { owned, entries } = stored(s);
        owned.set(OWNER, [
            { id: WS, kind: 'shared', name: 'Équipe' },
            { id: OTHER, kind: 'shared', name: 'Atelier' }
        ]);
        // Un second espace du même propriétaire, scellé lui aussi, dont il n'a pas encore d'exemplaire.
        await s.sealed.memberKeys.seal(OTHER, VAULT, WRITER);
        await s.sealed.memberKeys.insertKey(OTHER, VAULT, 1, WRITER);
        const blob = await seal(deviceCrypto, key, kid, 'x');
        entries.set(
            WS,
            Array.from({ length: 450 }, (_, i) => ({ id: i + 1, content: blob }))
        );
        entries.set(OTHER, [{ id: 900, content: blob }]);

        const seen: [number | undefined, number, number][] = [];
        let after: string | undefined;
        do {
            const page = await memberKeysExportFeature.handler(
                s.as(OWNER, { personal: true }),
                after === undefined ? {} : { after }
            );
            seen.push([page.sealed?.workspaceId, page.cells.length, page.sealed?.copies.length ?? 0]);
            if (page.sealed?.workspaceId === OTHER) {
                assert.equal(page.cells[0].path, `Espaces/Atelier/${FILE}`);
            }
            after = page.next ?? undefined;
        } while (after !== undefined);
        assert.deepEqual(seen, [
            [WS, 400, 1],
            [WS, 50, 1],
            [OTHER, 1, 0]
        ]);
    });

    it('ne rend rien d’un espace que l’appelant ne possède pas, et refuse une reprise qu’il n’a pas donnée', async () => {
        const s = space();
        const { kid, key } = await s.shared();
        const { owned, entries } = stored(s);
        owned.set(OWNER, [{ id: WS, kind: 'shared', name: 'Équipe' }]);
        owned.set(WRITER, [{ id: 6, kind: 'personal', name: 'Perso' }]);
        entries.set(WS, [{ id: 1, content: await seal(deviceCrypto, key, kid, 'un') }]);

        // Il détient la clé du coffre, mais l'archive de son compte ne porte pas cet espace.
        assert.deepEqual(await memberKeysExportFeature.handler(s.as(WRITER, { personal: true }), {}), {
            sealed: null,
            cells: [],
            next: null
        });
        for (const after of ['pas-une-reprise', Buffer.from('["9","x",null]').toString('base64url')]) {
            await assert.rejects(
                memberKeysExportFeature.handler(s.as(OWNER, { personal: true }), { after }),
                refused('validation')
            );
        }
    });
});

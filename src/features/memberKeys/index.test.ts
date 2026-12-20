import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { FeatureId, WorkspaceRoleRow } from '@deveye/types';
import {
    grantPendingKeys,
    newMemberKey,
    openMemberKeys,
    openSealed,
    seal,
    toBase64Url,
    type MemberSelf
} from '@deveye/types/crypto';

import type { Database } from '@/db';
import { memoryClientKeys } from '@/db/repos/clientKeys.fake';
import { memoryIdentityKeys } from '@/db/repos/identityKeys.fake';
import { memoryMemberKeys } from '@/db/repos/memberKeys.fake';
import { deviceCrypto } from '@/Services/debug/e2e/device';
import Encryption from '@/Services/Encryption';
import { forgetSessionDek, rememberSessionDek } from '@/Services/SecureStore';
import { FeatureError, type FeatureContext } from '../_define';
import { registerModules } from '../_sdk/register';
import {
    memberKeysEnableFeature,
    memberKeysGrantFeature,
    memberKeysMineFeature,
    memberKeysPendingFeature,
    memberKeysResealFeature,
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
    const sealed = memoryMemberKeys();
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

    return { db, sealed, escrow, roles, members, audits, beats, counts, as, identify, self, enable, distribute };
}

const refused = (code: string) => (error: unknown) => error instanceof FeatureError && error.code === code;

afterEach(() => {
    for (const userId of [OWNER, WRITER, READER, OUTSIDER]) forgetSessionDek(`session-${userId}`);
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
            s.sealed.features.map((f) => [f.workspace_id, f.feature, f.enabled_by, f.renewal_due]),
            [[WS, VAULT, OWNER, null]]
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
                stale: 0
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
        assert.equal((await memberKeysMineFeature.handler(s.as(OWNER), {})).features[0].stale, 3);
        assert.equal((await memberKeysStatusFeature.handler(s.as(OWNER), { feature: VAULT })).sealed?.stale, 3);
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
        assert.deepEqual(status.members, [
            { userId: OWNER, standing: 'holder' },
            { userId: READER, standing: 'blocked' }
        ]);
    });
});

describe('memberKeys.stale et memberKeys.reseal', () => {
    it('se refusent à un lecteur, à qui ne détient pas la clé, et tant que rien n’est scellé', async () => {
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
    });
});

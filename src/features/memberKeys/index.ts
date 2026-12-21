import {
    maybeFeatureDescriptor,
    memberKeysDisable,
    memberKeysEnable,
    memberKeysExport,
    memberKeysForget,
    memberKeysGrant,
    memberKeysMine,
    memberKeysPending,
    memberKeysReseal,
    memberKeysRotateBegin,
    memberKeysRotateFinish,
    memberKeysRotatePut,
    memberKeysStale,
    memberKeysStatus,
    type FeatureId,
    type LiveTopic,
    type MemberIdentity,
    type MemberKeyCopy,
    type MemberKeyLease,
    type SealedFeature
} from '@deveye/types';

import type { Database } from '@/db';
import type { FeatureKeyRow, MemberKeyRow } from '@/db/repos/memberKeys';
import { ownedWorkspaces, type OwnedWorkspace } from '@/Services/accountExport/folders';
import { nextWorkspaceKid, staleKeys } from '@/Services/clientKeys';
import {
    featureTierKeysOf,
    issueResealTicket,
    pendingCells,
    redeemResealTicket,
    remainingUnder,
    resealCells,
    stalePage,
    unheldPage,
    type TierScope
} from '@/Services/clientTier';
import type Encryption from '@/Services/Encryption';
import {
    departureOf,
    eligible,
    entitled,
    holdersOf,
    keepRenewalLease,
    leaseOf,
    reconcile,
    releaseRenewalLease,
    renewalDueOf,
    renewalLease,
    retiringOf,
    sealable,
    standings,
    strandedOf,
    takeRenewalLease,
    unsealingOf,
    waitingFor,
    type SealedFeatureState
} from '@/Services/memberKeys';
import { hasLiveDek } from '@/Services/SecureStore';
import { defineFeature, FeatureError, type FeatureContext, type FeatureDefinition } from '../_define';
import { exportedClientCells, moduleClientCells } from '../_sdk/register';
import { exportedCells } from '../clientKeys';
import { assertShared } from '../workspace/members';

/**
 * Les clés des fonctionnalités d'un espace partagé passées de bout en bout :
 * ce que le navigateur d'un membre tire, scelle pour les autres, leur transmet,
 * renouvelle et retire, et que le serveur ne fait que ranger. Voir
 * `Services/memberKeys.ts` pour ce qu'un départ ou un changement de rôle en
 * fait.
 */

const labelOf = (feature: FeatureId): string => maybeFeatureDescriptor(feature)?.label ?? feature;

function assertSealable(ctx: FeatureContext, feature: FeatureId): void {
    assertShared(ctx);
    if (!sealable(feature)) {
        throw new FeatureError('validation', 'Cette fonctionnalité ne se chiffre pas de bout en bout');
    }
}

/** Une clé se pose et se transmet par une session qui a donné le mot de passe : c'est lui qui ouvre la paire de clés. */
function assertUnlocked(ctx: FeatureContext): void {
    if (!hasLiveDek(ctx.sessionId)) {
        throw new FeatureError('locked', 'Password encryption is locked; unlock with your password');
    }
}

const cellsOf = (feature: string) => moduleClientCells().filter((cell) => cell.feature === feature);

function leaseNow(workspaceId: number, feature: string): MemberKeyLease | null {
    const lease = renewalLease(workspaceId, feature);
    return lease ? leaseOf(lease) : null;
}

/**
 * Les cellules de la fonctionnalité qui ne sont pas encore sous sa clé
 * courante, et parmi elles celles que le serveur sait encore ouvrir.
 */
async function staleOf(
    db: Database,
    crypt: Encryption,
    scope: TierScope,
    feature: string
): Promise<{ stale: number; escrowed: number }> {
    const keys = await featureTierKeysOf(db, crypt, scope, feature);
    const cells = cellsOf(feature);
    const { legacy, stale } = await pendingCells(db.queryable, cells, scope.id, keys);
    if (legacy + stale === 0) return { stale: 0, escrowed: 0 };
    let escrowed = legacy;
    for (const kid of keys.held.keys()) {
        if (kid !== keys.current) escrowed += await remainingUnder(db.queryable, cells, scope.id, kid);
    }
    return { stale: legacy + stale, escrowed };
}

/** Le travail sur une clé va à l'appareil qui en tient le bail : un autre l'a repris quand celui-ci a tardé. */
function assertLease(ctx: FeatureContext, feature: string): void {
    if (!keepRenewalLease(ctx.workspaceId, feature, ctx.sessionId)) {
        throw new FeatureError('conflict', 'Un autre appareil a repris le travail sur cette clé');
    }
}

/** La fonctionnalité scellée dont l'appelant tient la clé courante, sinon un refus : lui seul la convertit et la transmet. */
async function heldBy(ctx: FeatureContext, feature: FeatureId, kid?: number): Promise<SealedFeatureState> {
    const state = (await reconcile(ctx.db, ctx.workspaceId)).find((s) => s.row.feature === feature);
    if (!state || (kid !== undefined && state.current.kid !== kid)) throw staleKeys();
    if (!holdersOf(state).includes(ctx.userId)) {
        throw new FeatureError('forbidden', 'Vous ne détenez pas la clé de cette fonctionnalité');
    }
    return state;
}

/** Les exemplaires qu'un compte a de ces clés : ce que sa paire ouvre. */
function copiesOf(keys: readonly FeatureKeyRow[], copies: readonly MemberKeyRow[], userId: number): MemberKeyCopy[] {
    const byId = new Map(keys.map((key) => [key.id, key]));
    return copies
        .filter((copy) => copy.user_id === userId)
        .flatMap((copy) => {
            const key = byId.get(copy.key_id);
            return key
                ? [
                      {
                          kid: key.kid,
                          state: key.state,
                          sealed: copy.sealed,
                          senderKey: copy.sender_key,
                          sealedBy: copy.sealed_by
                      }
                  ]
                : [];
        });
}

export const memberKeysMineFeature: FeatureDefinition<
    typeof memberKeysMine.command,
    typeof memberKeysMine.input,
    typeof memberKeysMine.output
> = defineFeature({
    ...memberKeysMine,
    handler: async (ctx) => {
        const identity = (await ctx.db.userIdentityKeys.get(ctx.userId)) !== null;
        if (ctx.workspace.kind !== 'shared') return { userId: ctx.userId, identity, features: [] };
        const features: SealedFeature[] = [];
        let joined: number | null = null;
        for (const state of await reconcile(ctx.db, ctx.workspaceId)) {
            if (!state.entitled.has(ctx.userId)) continue;
            const holders = holdersOf(state);
            let since: number | null = null;
            if (!holders.includes(ctx.userId)) {
                joined ??= Number(
                    (await ctx.db.workspaceMembers.listByWorkspaceIds([ctx.workspaceId])).find(
                        (m) => m.user_id === ctx.userId
                    )?.date ?? 0
                );
                since = Math.max(state.row.enabled_at, joined);
            }
            features.push({
                feature: state.row.feature,
                current: state.current.kid,
                copies: copiesOf(state.keys, state.copies, ctx.userId),
                holders,
                since,
                ...(await staleOf(ctx.db, ctx.crypt, ctx.workspace, state.row.feature)),
                renewalDue: renewalDueOf(state),
                renewing: leaseNow(ctx.workspaceId, state.row.feature),
                canRenew: holders.includes(ctx.userId) && ctx.canFeature(state.row.feature as FeatureId, 'write'),
                unsealing: unsealingOf(state)
            });
        }
        return { userId: ctx.userId, identity, features };
    }
});

export const memberKeysStatusFeature: FeatureDefinition<
    typeof memberKeysStatus.command,
    typeof memberKeysStatus.input,
    typeof memberKeysStatus.output
> = defineFeature({
    ...memberKeysStatus,
    handler: async (ctx, input) => {
        ctx.assertFeature(input.feature, 'read');
        assertSealable(ctx, input.feature);
        const state = (await reconcile(ctx.db, ctx.workspaceId)).find((s) => s.row.feature === input.feature);
        const rights =
            state?.entitled ??
            (await entitled(ctx.db, ctx.workspaceId, [input.feature])).get(input.feature)?.members ??
            new Set<number>();
        const identities = await eligible(ctx.db, ctx.workspaceId);
        const renewedAt = state?.renewed[0]?.renewed_at ?? null;
        const holders = state ? holdersOf(state) : [];
        const stranded = state && holders.length === 0 ? strandedOf(state) : [];
        const names = new Map((await ctx.db.users.findByIds(stranded)).map((user) => [user.id, user.username]));
        const manages = ctx.can('workspace.manage') && ctx.canFeature(input.feature, 'write');
        return {
            sealed: state
                ? {
                      kid: state.current.kid,
                      enabledBy: state.row.enabled_by,
                      enabledAt: state.row.enabled_at,
                      renewalDue: renewalDueOf(state),
                      departed: state.departed.map(departureOf),
                      renewed: renewedAt === null ? null : { at: renewedAt, departed: state.renewed.map(departureOf) },
                      renewing: leaseNow(ctx.workspaceId, input.feature),
                      ...(await staleOf(ctx.db, ctx.crypt, ctx.workspace, input.feature)),
                      unsealing: state.row.unsealing_at,
                      stranded: stranded.map((userId) => ({ userId, username: names.get(userId) ?? null }))
                  }
                : null,
            members: standings(rights, identities, state),
            canEnable: !state && manages && identities.has(ctx.userId),
            canRenew: holders.includes(ctx.userId) && ctx.canFeature(input.feature, 'write'),
            canDisable: state !== undefined && !unsealingOf(state) && manages && holders.includes(ctx.userId),
            canForget: state !== undefined && manages && holders.length === 0,
            nextKid: await nextWorkspaceKid(ctx.db, ctx.workspaceId)
        };
    }
});

export const memberKeysEnableFeature: FeatureDefinition<
    typeof memberKeysEnable.command,
    typeof memberKeysEnable.input,
    typeof memberKeysEnable.output
> = defineFeature({
    ...memberKeysEnable,
    mutates: true,
    access: { capabilities: ['workspace.manage'] },
    handler: async (ctx, input) => {
        ctx.assertFeature(input.feature, 'write');
        assertSealable(ctx, input.feature);
        const identity = await ctx.db.userIdentityKeys.get(ctx.userId);
        if (!identity) {
            throw new FeatureError(
                'conflict',
                'Activez d’abord le chiffrement par mot de passe de votre compte : sans lui, le serveur garderait une copie de la clé'
            );
        }
        assertUnlocked(ctx);
        await ctx.db.transaction(async (tx) => {
            if (input.kid !== (await nextWorkspaceKid(tx, ctx.workspaceId))) throw staleKeys();
            if (!(await tx.memberKeys.seal(ctx.workspaceId, input.feature, ctx.userId))) {
                throw new FeatureError('conflict', 'Cette fonctionnalité est déjà chiffrée de bout en bout');
            }
            const keyId = await tx.memberKeys.insertKey(ctx.workspaceId, input.feature, input.kid, ctx.userId);
            if (keyId === null) throw staleKeys();
            await tx.memberKeys.insertCopy({
                key_id: keyId,
                workspace_id: ctx.workspaceId,
                user_id: ctx.userId,
                sealed: input.sealed,
                sender_key: identity.public_key,
                sealed_by: ctx.userId
            });
        });
        // Les vues ouvertes de la fonctionnalité relisent sous quelle clé elles scellent.
        ctx.live?.changed(ctx.workspaceId, [input.feature as LiveTopic], ctx.userId);
        ctx.audit({
            action: 'memberKeys.enable',
            level: 'warning',
            description: `Chiffrement de bout en bout activé : « ${labelOf(input.feature)} »`,
            metadata: { feature: input.feature, kid: input.kid }
        });
        return { kid: input.kid };
    }
});

export const memberKeysPendingFeature: FeatureDefinition<
    typeof memberKeysPending.command,
    typeof memberKeysPending.input,
    typeof memberKeysPending.output
> = defineFeature({
    ...memberKeysPending,
    access: { scope: 'account' },
    handler: async (ctx) => {
        const pending = [];
        const renewals = [];
        const members = new Map<number, MemberIdentity>();
        for (const workspaceId of await ctx.db.memberKeys.workspacesHeldBy(ctx.userId)) {
            const workspace = await ctx.db.workspaces.findById(workspaceId);
            if (!workspace) continue;
            const scope: TierScope = { id: workspace.id, kind: workspace.kind, ownerUserId: workspace.owner_user_id };
            const identities = await eligible(ctx.db, workspaceId);
            for (const state of await reconcile(ctx.db, workspaceId)) {
                const feature = state.row.feature;
                const copy = state.copies.find((c) => c.key_id === state.current.id && c.user_id === ctx.userId);
                if (!copy || !state.entitled.has(ctx.userId)) continue;
                for (const userId of state.entitled) {
                    const publicKey = identities.get(userId);
                    if (userId !== ctx.userId && publicKey !== undefined) members.set(userId, { userId, publicKey });
                }
                const waiting = waitingFor(state, identities);
                if (waiting.length > 0) {
                    pending.push({
                        workspaceId,
                        feature,
                        kid: state.current.kid,
                        copy: { sealed: copy.sealed, senderKey: copy.sender_key },
                        waiting
                    });
                }
                if (!state.writers.has(ctx.userId)) continue;
                const { stale } = await staleOf(ctx.db, ctx.crypt, scope, feature);
                if (unsealingOf(state) || state.departed.length > 0 || retiringOf(state).length > 0 || stale > 0) {
                    renewals.push({
                        workspaceId,
                        feature,
                        stale,
                        renewalDue: renewalDueOf(state),
                        renewing: leaseNow(workspaceId, feature)
                    });
                }
            }
        }
        return {
            userId: ctx.userId,
            pending,
            renewals,
            members: [...members.values()].sort((a, b) => a.userId - b.userId)
        };
    }
});

export const memberKeysGrantFeature: FeatureDefinition<
    typeof memberKeysGrant.command,
    typeof memberKeysGrant.input,
    typeof memberKeysGrant.output
> = defineFeature({
    ...memberKeysGrant,
    mutates: true,
    handler: async (ctx, input) => {
        ctx.assertFeature(input.feature, 'read');
        assertSealable(ctx, input.feature);
        assertUnlocked(ctx);
        const state = await heldBy(ctx, input.feature, input.kid);
        const identity = await ctx.db.userIdentityKeys.get(ctx.userId);
        if (!identity) throw staleKeys();
        const waiting = new Set(waitingFor(state, await eligible(ctx.db, ctx.workspaceId)).map((m) => m.userId));
        let granted = 0;
        for (const copy of input.copies) {
            if (!waiting.has(copy.userId)) continue;
            const added = await ctx.db.memberKeys.insertCopy({
                key_id: state.current.id,
                workspace_id: ctx.workspaceId,
                user_id: copy.userId,
                sealed: copy.sealed,
                sender_key: identity.public_key,
                sealed_by: ctx.userId
            });
            if (added) granted += 1;
        }
        if (granted > 0) {
            ctx.audit({
                action: 'memberKeys.grant',
                description: `Clé de « ${labelOf(input.feature)} » transmise à ${granted} membre${granted > 1 ? 's' : ''}`,
                metadata: { feature: input.feature, kid: input.kid, granted }
            });
        }
        return { granted };
    }
});

export const memberKeysRotateBeginFeature: FeatureDefinition<
    typeof memberKeysRotateBegin.command,
    typeof memberKeysRotateBegin.input,
    typeof memberKeysRotateBegin.output
> = defineFeature({
    ...memberKeysRotateBegin,
    handler: async (ctx, input) => {
        // Renouveler une clé, c'est réécrire ce qu'elle scelle : un lecteur ne le fait pas.
        ctx.assertFeature(input.feature, 'write');
        assertSealable(ctx, input.feature);
        assertUnlocked(ctx);
        const state = await heldBy(ctx, input.feature);
        const held = renewalLease(ctx.workspaceId, input.feature);
        if (held && held.sessionId !== ctx.sessionId) return { step: 'busy' as const, lease: leaseOf(held) };
        // Une clé qui s'en va ne se renouvelle pas : il ne reste qu'à en sortir ce qu'elle scelle.
        const unsealing = unsealingOf(state);
        const due = !unsealing && state.departed.length > 0;
        if (!due && !unsealing && retiringOf(state).length === 0) {
            const { stale } = await staleOf(ctx.db, ctx.crypt, ctx.workspace, input.feature);
            if (stale === 0) {
                releaseRenewalLease(ctx.workspaceId, input.feature, ctx.sessionId);
                return { step: 'idle' as const };
            }
        }
        const lease = leaseOf(takeRenewalLease(ctx.workspaceId, input.feature, ctx.userId, ctx.sessionId).lease);
        if (!due) return { step: 'cells' as const, lease };
        const identities = await eligible(ctx.db, ctx.workspaceId);
        return {
            step: 'key' as const,
            kid: await nextWorkspaceKid(ctx.db, ctx.workspaceId),
            recipients: [...state.entitled]
                .sort((a, b) => a - b)
                .flatMap((userId) => {
                    const publicKey = identities.get(userId);
                    return userId !== ctx.userId && publicKey !== undefined ? [{ userId, publicKey }] : [];
                }),
            lease
        };
    }
});

export const memberKeysRotatePutFeature: FeatureDefinition<
    typeof memberKeysRotatePut.command,
    typeof memberKeysRotatePut.input,
    typeof memberKeysRotatePut.output
> = defineFeature({
    ...memberKeysRotatePut,
    mutates: true,
    handler: async (ctx, input) => {
        ctx.assertFeature(input.feature, 'write');
        assertSealable(ctx, input.feature);
        assertUnlocked(ctx);
        const state = await heldBy(ctx, input.feature);
        if (unsealingOf(state)) throw staleKeys();
        assertLease(ctx, input.feature);
        const identity = await ctx.db.userIdentityKeys.get(ctx.userId);
        if (!identity) throw staleKeys();
        if (!input.copies.some((copy) => copy.userId === ctx.userId)) {
            // Sans son propre exemplaire, plus personne ne pourrait la transmettre.
            throw new FeatureError('validation', 'La clé renouvelée doit être scellée pour le compte qui la pose');
        }
        const identities = await eligible(ctx.db, ctx.workspaceId);
        let holders = 0;
        await ctx.db.transaction(async (tx) => {
            if (input.kid !== (await nextWorkspaceKid(tx, ctx.workspaceId))) throw staleKeys();
            const keyId = await tx.memberKeys.insertKey(ctx.workspaceId, input.feature, input.kid, ctx.userId);
            if (keyId === null) throw staleKeys();
            await tx.memberKeys.retireOthers(ctx.workspaceId, input.feature, keyId);
            for (const copy of input.copies) {
                if (!state.entitled.has(copy.userId) || !identities.has(copy.userId)) continue;
                const added = await tx.memberKeys.insertCopy({
                    key_id: keyId,
                    workspace_id: ctx.workspaceId,
                    user_id: copy.userId,
                    sealed: copy.sealed,
                    sender_key: identity.public_key,
                    sealed_by: ctx.userId
                });
                if (added) holders += 1;
            }
            await tx.memberKeys.markRenewed(ctx.workspaceId, input.feature, Math.floor(Date.now() / 1000));
        });
        // Les vues ouvertes de la fonctionnalité relisent sous quelle clé elles scellent.
        ctx.live?.changed(ctx.workspaceId, [input.feature as LiveTopic], ctx.userId);
        ctx.audit({
            action: 'memberKeys.rotate',
            level: 'warning',
            description: `Clé de « ${labelOf(input.feature)} » renouvelée`,
            metadata: { feature: input.feature, kid: input.kid, holders }
        });
        return { kid: input.kid, holders };
    }
});

export const memberKeysRotateFinishFeature: FeatureDefinition<
    typeof memberKeysRotateFinish.command,
    typeof memberKeysRotateFinish.input,
    typeof memberKeysRotateFinish.output
> = defineFeature({
    ...memberKeysRotateFinish,
    mutates: true,
    handler: async (ctx, input) => {
        ctx.assertFeature(input.feature, 'write');
        assertSealable(ctx, input.feature);
        const state = await heldBy(ctx, input.feature);
        assertLease(ctx, input.feature);
        if (unsealingOf(state)) return unsealed(ctx, input.feature, state);
        const retiring = retiringOf(state);
        const emptied: number[] = [];
        for (const key of retiring) {
            const left = await remainingUnder(ctx.db.queryable, cellsOf(input.feature), ctx.workspaceId, key.kid);
            if (left === 0) emptied.push(key.id);
        }
        await ctx.db.memberKeys.dropRetired(ctx.workspaceId, emptied);
        releaseRenewalLease(ctx.workspaceId, input.feature, ctx.sessionId);
        const { stale } = await staleOf(ctx.db, ctx.crypt, ctx.workspace, input.feature);
        if (emptied.length > 0) {
            ctx.audit({
                action: 'memberKeys.retire',
                description: `Ancienne clé de « ${labelOf(input.feature)} » retirée : plus rien n’est scellé dessous`,
                metadata: { feature: input.feature, keys: emptied.length }
            });
        }
        return { done: stale === 0 && emptied.length === retiring.length, stale };
    }
});

/**
 * La fin d'un retour sous la clé de l'espace : quand plus rien n'est sous une
 * clé des membres, ces clés partent, et la fonctionnalité se rouvre à tous
 * ceux qui en ont le droit.
 */
async function unsealed(
    ctx: FeatureContext,
    feature: FeatureId,
    state: SealedFeatureState
): Promise<{ done: boolean; stale: number }> {
    let left = 0;
    for (const key of state.keys) {
        left += await remainingUnder(ctx.db.queryable, cellsOf(feature), ctx.workspaceId, key.kid);
    }
    if (left === 0) await ctx.db.memberKeys.unseal(ctx.workspaceId, feature, false);
    releaseRenewalLease(ctx.workspaceId, feature, ctx.sessionId);
    const { stale } = await staleOf(ctx.db, ctx.crypt, ctx.workspace, feature);
    if (left > 0) return { done: false, stale };
    // Ceux qui attendaient la clé n'ont plus rien à attendre.
    ctx.live?.changed(ctx.workspaceId, ['workspace', feature as LiveTopic], ctx.userId);
    ctx.audit({
        action: 'memberKeys.disable',
        level: 'warning',
        description: `Chiffrement de bout en bout retiré : « ${labelOf(feature)} »`,
        metadata: { feature }
    });
    return { done: stale === 0, stale };
}

export const memberKeysDisableFeature: FeatureDefinition<
    typeof memberKeysDisable.command,
    typeof memberKeysDisable.input,
    typeof memberKeysDisable.output
> = defineFeature({
    ...memberKeysDisable,
    mutates: true,
    access: { capabilities: ['workspace.manage'] },
    handler: async (ctx, input) => {
        ctx.assertFeature(input.feature, 'write');
        assertSealable(ctx, input.feature);
        assertUnlocked(ctx);
        await heldBy(ctx, input.feature);
        const at = Math.floor(Date.now() / 1000);
        if (!(await ctx.db.memberKeys.beginUnsealing(ctx.workspaceId, input.feature, at))) {
            throw new FeatureError('conflict', 'Le retrait de ce chiffrement est déjà en cours');
        }
        // Un renouvellement en route n'a plus lieu d'être : son appareil l'apprend au prochain pas.
        releaseRenewalLease(ctx.workspaceId, input.feature);
        ctx.live?.changed(ctx.workspaceId, ['workspace', input.feature as LiveTopic], ctx.userId);
        ctx.audit({
            action: 'memberKeys.disableBegin',
            level: 'warning',
            description: `Retrait du chiffrement de bout en bout demandé : « ${labelOf(input.feature)} »`,
            metadata: { feature: input.feature }
        });
        return { unsealing: at };
    }
});

export const memberKeysForgetFeature: FeatureDefinition<
    typeof memberKeysForget.command,
    typeof memberKeysForget.input,
    typeof memberKeysForget.output
> = defineFeature({
    ...memberKeysForget,
    mutates: true,
    access: { capabilities: ['workspace.manage'] },
    handler: async (ctx, input) => {
        ctx.assertFeature(input.feature, 'write');
        assertSealable(ctx, input.feature);
        const state = (await reconcile(ctx.db, ctx.workspaceId)).find((s) => s.row.feature === input.feature);
        if (!state) throw staleKeys();
        if (holdersOf(state).length > 0) {
            throw new FeatureError('conflict', 'Un membre détient encore la clé de cette fonctionnalité');
        }
        let lost = 0;
        for (const key of state.keys) {
            lost += await remainingUnder(ctx.db.queryable, cellsOf(input.feature), ctx.workspaceId, key.kid);
        }
        await ctx.db.memberKeys.unseal(ctx.workspaceId, input.feature, true);
        releaseRenewalLease(ctx.workspaceId, input.feature);
        ctx.live?.changed(ctx.workspaceId, ['workspace', input.feature as LiveTopic], ctx.userId);
        ctx.audit({
            action: 'memberKeys.forget',
            level: 'warning',
            description: `Clé de « ${labelOf(input.feature)} » abandonnée : plus aucun membre ne la détenait`,
            metadata: { feature: input.feature, lost }
        });
        return { lost };
    }
});

export const memberKeysStaleFeature: FeatureDefinition<
    typeof memberKeysStale.command,
    typeof memberKeysStale.input,
    typeof memberKeysStale.output
> = defineFeature({
    ...memberKeysStale,
    handler: async (ctx, input) => {
        // Resceller, c'est réécrire : un lecteur ne le fait pas.
        ctx.assertFeature(input.feature, 'write');
        assertSealable(ctx, input.feature);
        assertUnlocked(ctx);
        await heldBy(ctx, input.feature);
        assertLease(ctx, input.feature);
        const page = await stalePage(
            ctx.db.queryable,
            cellsOf(input.feature),
            ctx.workspaceId,
            await featureTierKeysOf(ctx.db, ctx.crypt, ctx.workspace, input.feature),
            (from) => (from === 'session' ? ctx.secure : ctx.secure.open),
            input.after
        );
        const ticket = issueResealTicket(
            ctx.userId,
            ctx.sessionId,
            page.cells.map((cell) => cell.ref)
        );
        return { ticket, ...page };
    }
});

export const memberKeysResealFeature: FeatureDefinition<
    typeof memberKeysReseal.command,
    typeof memberKeysReseal.input,
    typeof memberKeysReseal.output
> = defineFeature({
    ...memberKeysReseal,
    handler: async (ctx, input) => {
        ctx.assertFeature(input.feature, 'write');
        assertSealable(ctx, input.feature);
        await heldBy(ctx, input.feature);
        assertLease(ctx, input.feature);
        redeemResealTicket(
            input.ticket,
            ctx.userId,
            ctx.sessionId,
            input.cells.map((cell) => cell.ref)
        );
        const written = await resealCells(
            ctx.db.queryable,
            cellsOf(input.feature),
            ctx.workspaceId,
            await featureTierKeysOf(ctx.db, ctx.crypt, ctx.workspace, input.feature),
            input.cells
        );
        if (written > 0) {
            // Ce que les vues ouvertes tiennent en main vient de changer de clé.
            ctx.live?.changed(ctx.workspaceId, ['workspace', input.feature as LiveTopic], ctx.userId);
            ctx.audit({
                action: 'memberKeys.reseal',
                description: `Données de « ${labelOf(input.feature)} » rescellées sous sa clé courante`,
                metadata: { feature: input.feature, cells: written }
            });
        }
        return { written };
    }
});

/** Où `memberKeys.export` reprend : une fonctionnalité d'un espace, et la reprise de ses cellules, `null` quand elle est finie. */
interface ExportCursor {
    workspaceId: number;
    feature: string;
    after: string | null;
}

const exportCursor = (at: ExportCursor): string =>
    Buffer.from(JSON.stringify([at.workspaceId, at.feature, at.after])).toString('base64url');

function exportCursorOf(text: string): ExportCursor {
    let parsed: unknown;
    try {
        parsed = JSON.parse(Buffer.from(text, 'base64url').toString('utf8'));
    } catch {
        parsed = null;
    }
    const [workspaceId, feature, after] = Array.isArray(parsed) ? (parsed as unknown[]) : [];
    if (
        typeof workspaceId !== 'number' ||
        !Number.isSafeInteger(workspaceId) ||
        typeof feature !== 'string' ||
        (after !== null && typeof after !== 'string')
    ) {
        throw new FeatureError('validation', 'Reprise inconnue');
    }
    return { workspaceId, feature, after };
}

export const memberKeysExportFeature: FeatureDefinition<
    typeof memberKeysExport.command,
    typeof memberKeysExport.input,
    typeof memberKeysExport.output
> = defineFeature({
    ...memberKeysExport,
    access: { scope: 'account' },
    handler: async (ctx, input) => {
        const from = input.after === undefined ? null : exportCursorOf(input.after);
        // L'archive ne porte que les espaces que le compte possède : le fichier qui la complète aussi.
        const todo: { workspace: OwnedWorkspace; feature: string; keys: FeatureKeyRow[] }[] = [];
        for (const workspace of await ownedWorkspaces(ctx.db.queryable, ctx.userId)) {
            if (workspace.kind !== 'shared' || (from && workspace.id < from.workspaceId)) continue;
            const keys = await ctx.db.memberKeys.keys(workspace.id);
            for (const feature of [...new Set(keys.map((key) => key.feature))].sort()) {
                const done =
                    from?.workspaceId === workspace.id &&
                    (feature < from.feature || (feature === from.feature && from.after === null));
                if (!done) todo.push({ workspace, feature, keys: keys.filter((key) => key.feature === feature) });
            }
        }
        for (const [i, { workspace, feature, keys }] of todo.entries()) {
            const scope: TierScope = { id: workspace.id, kind: workspace.kind, ownerUserId: ctx.userId };
            const resumed = from?.workspaceId === workspace.id && from.feature === feature;
            const page = await unheldPage(
                ctx.db.queryable,
                exportedClientCells().filter((cell) => cell.feature === feature),
                workspace.id,
                await featureTierKeysOf(ctx.db, ctx.crypt, scope, feature),
                resumed ? (from.after ?? undefined) : undefined
            );
            if (page.cells.length === 0) continue;
            const at = { workspaceId: workspace.id, feature };
            return {
                sealed: {
                    ...at,
                    copies: copiesOf(keys, await ctx.db.memberKeys.copies(workspace.id), ctx.userId)
                },
                cells: exportedCells(workspace.folder, page.cells),
                next:
                    page.next !== null
                        ? exportCursor({ ...at, after: page.next })
                        : i + 1 < todo.length
                          ? exportCursor({ ...at, after: null })
                          : null
            };
        }
        return { sealed: null, cells: [], next: null };
    }
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const memberKeysFeatures: FeatureDefinition<string, any, any>[] = [
    memberKeysMineFeature,
    memberKeysStatusFeature,
    memberKeysEnableFeature,
    memberKeysDisableFeature,
    memberKeysForgetFeature,
    memberKeysPendingFeature,
    memberKeysGrantFeature,
    memberKeysRotateBeginFeature,
    memberKeysRotatePutFeature,
    memberKeysRotateFinishFeature,
    memberKeysStaleFeature,
    memberKeysResealFeature,
    memberKeysExportFeature
];

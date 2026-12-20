import {
    maybeFeatureDescriptor,
    memberKeysEnable,
    memberKeysGrant,
    memberKeysMine,
    memberKeysPending,
    memberKeysReseal,
    memberKeysStale,
    memberKeysStatus,
    type FeatureId,
    type LiveTopic,
    type SealedFeature
} from '@deveye/types';

import { nextWorkspaceKid, staleKeys } from '@/Services/clientKeys';
import {
    featureTierKeysOf,
    issueResealTicket,
    pendingCells,
    redeemResealTicket,
    resealCells,
    stalePage
} from '@/Services/clientTier';
import {
    eligible,
    entitled,
    holdersOf,
    reconcile,
    sealable,
    standings,
    waitingFor,
    type SealedFeatureState
} from '@/Services/memberKeys';
import { hasLiveDek } from '@/Services/SecureStore';
import { defineFeature, FeatureError, type FeatureContext, type FeatureDefinition } from '../_define';
import { moduleClientCells } from '../_sdk/register';
import { assertShared } from '../workspace/members';

/**
 * Les clés des fonctionnalités d'un espace partagé passées de bout en bout :
 * ce que le navigateur d'un membre tire, scelle pour les autres et leur
 * transmet, et que le serveur ne fait que ranger. Voir `Services/memberKeys.ts`
 * pour ce qu'un départ ou un changement de rôle en fait.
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

/** Les cellules de la fonctionnalité qui ne sont pas encore sous sa clé courante. */
async function staleCount(ctx: FeatureContext, feature: string): Promise<number> {
    const keys = await featureTierKeysOf(ctx.db, ctx.crypt, ctx.workspace, feature);
    const { legacy, stale } = await pendingCells(ctx.db.queryable, cellsOf(feature), ctx.workspaceId, keys);
    return legacy + stale;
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
            const kinds = new Map(state.keys.map((key) => [key.id, key]));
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
                copies: state.copies
                    .filter((copy) => copy.user_id === ctx.userId)
                    .flatMap((copy) => {
                        const key = kinds.get(copy.key_id);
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
                    }),
                holders,
                since,
                stale: await staleCount(ctx, state.row.feature)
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
            (await entitled(ctx.db, ctx.workspaceId, [input.feature])).get(input.feature) ??
            new Set<number>();
        const identities = await eligible(ctx.db, ctx.workspaceId);
        return {
            sealed: state
                ? {
                      kid: state.current.kid,
                      enabledBy: state.row.enabled_by,
                      enabledAt: state.row.enabled_at,
                      renewalDue: state.row.renewal_due,
                      stale: await staleCount(ctx, input.feature)
                  }
                : null,
            members: standings(rights, identities, state),
            canEnable:
                !state &&
                ctx.can('workspace.manage') &&
                ctx.canFeature(input.feature, 'write') &&
                identities.has(ctx.userId),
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
        for (const workspaceId of await ctx.db.memberKeys.workspacesHeldBy(ctx.userId)) {
            const identities = await eligible(ctx.db, workspaceId);
            for (const state of await reconcile(ctx.db, workspaceId)) {
                const copy = state.copies.find((c) => c.key_id === state.current.id && c.user_id === ctx.userId);
                const waiting = copy ? waitingFor(state, identities) : [];
                if (!copy || waiting.length === 0) continue;
                pending.push({
                    workspaceId,
                    feature: state.row.feature,
                    kid: state.current.kid,
                    copy: { sealed: copy.sealed, senderKey: copy.sender_key },
                    waiting
                });
            }
        }
        return { userId: ctx.userId, pending };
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
                description: `Données de « ${labelOf(input.feature)} » rescellées sous sa clé de bout en bout`,
                metadata: { feature: input.feature, cells: written }
            });
        }
        return { written };
    }
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const memberKeysFeatures: FeatureDefinition<string, any, any>[] = [
    memberKeysMineFeature,
    memberKeysStatusFeature,
    memberKeysEnableFeature,
    memberKeysPendingFeature,
    memberKeysGrantFeature,
    memberKeysStaleFeature,
    memberKeysResealFeature
];

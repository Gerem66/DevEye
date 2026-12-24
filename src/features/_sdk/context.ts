import type {
    FeatureServer,
    SdkFeatureContext,
    SdkNet,
    SdkOrigins,
    SdkProviders,
    SdkSocketTransport
} from '@deveye/types/sdk/server';
import { env } from '@/Utils/Env';
import { signModuleTicket, verifyModuleTicket } from '@/auth/jwt';
import { sdkLive, serverKeysOf } from './host';
import { FeatureError } from '@deveye/types/sdk/server';
import {
    PROJECTS_USAGE_PROVIDER,
    resolveExtras,
    type FeatureManifest,
    type ProjectsUsageProvider
} from '@deveye/types/sdk';
import { liveCursorChannelSchema, type NotificationFeature } from '@deveye/types';

import type { FeatureContext } from '@/features/_define';
import { accountUsages } from '@/features/_quota';
import { shareScope } from '@/features/_sharing';
import { assertStepUp } from '@/features/stepup';
import { sdkDomains } from './domains';
import { createFacade } from './facade';
import { moduleManifest } from './register';
import { accountChanged } from './live';
import { adminPending } from '@/Services/adminPending';
import { safeFetch } from '@/Services/netFetch';
import { cipherOfTier } from '@/Services/SecureStore';
import { assertFresh, currentOf, featureTierKeysOf } from '@/Services/clientTier';
import { createQuota, quotaCounter } from './quota';
import { createFeatureStore } from './store';

/**
 * Adapte le contexte natif en contexte SDK, par requête : rien de ce qui n'est
 * pas listé dans `SdkFeatureContext` ne traverse. Le repo du module est
 * construit une fois par processus (`register.ts`) ; le store et la façade se
 * construisent par requête, liés à l'espace de l'enveloppe.
 */
/**
 * Où vit DevEye, sans barre finale : l'origine des membres et celle des routes
 * publiques (`AUDIENCE_ORIGIN`, sinon la même), qui diffère quand elles sont
 * exposées à part. Le serveur seul la connaît : le navigateur d'un membre ne
 * voit que la première. `site` est la vitrine (`SITE_URL`), où vivent les
 * pages légales ; `null` sans site.
 */
export const ORIGINS: SdkOrigins = {
    app: env.PUBLIC_ORIGIN.replace(/\/+$/, ''),
    public: (env.AUDIENCE_ORIGIN || env.PUBLIC_ORIGIN).replace(/\/+$/, ''),
    site: env.SITE_URL ? env.SITE_URL.replace(/\/+$/, '') : null
};

/** Le garde de l'app, le même que celui des modules in-repo : un garde écrit deux fois se corrige une fois. */
const NET: SdkNet = {
    // Le `Response` d'undici et celui du runtime ont la même forme, pas le même type.
    fetch: (input, init) => safeFetch(input, init) as unknown as Promise<Response>
};

export function createSdkContext(
    ctx: FeatureContext,
    manifest: FeatureManifest,
    repo: unknown,
    providers: SdkProviders,
    quotas: FeatureServer['quotas']
): SdkFeatureContext {
    const extras = resolveExtras(manifest.extraPermissions, ctx.isOwner, ctx.extrasFor(manifest.id));
    return {
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
        workspace: { id: ctx.workspace.id, kind: ctx.workspace.kind, name: ctx.workspace.name },
        isOwner: ctx.isOwner,
        isAdmin: ctx.isAdmin,
        canWrite: ctx.canFeature(manifest.id, 'write'),
        ...extras,
        repo,
        store: createFeatureStore(ctx.db.featureKv, manifest.id, ctx.workspaceId, {
            open: ctx.secure.open,
            guarded: ctx.secure
        }),
        cipher: (mode) => cipherOfTier(mode, { server: ctx.secure.open, session: ctx.secure }),
        clientTier: {
            assertFresh: async (blob) =>
                assertFresh(await featureTierKeysOf(ctx.db, ctx.crypt, ctx.workspace, manifest.id), blob),
            current: async () => currentOf(await featureTierKeysOf(ctx.db, ctx.crypt, ctx.workspace, manifest.id))
        },
        deveye: createFacade({
            db: ctx.db,
            cipher: ctx.secure.open,
            workspaceId: ctx.workspaceId,
            userId: ctx.userId,
            ownerUserId: ctx.workspace.ownerUserId,
            isAdmin: ctx.isAdmin,
            workspaceKind: ctx.workspace.kind,
            manifest,
            logger: ctx.logger,
            providers,
            accountUsages: (ids) => accountUsages(ctx.db, ids),
            // Les permissions d'Appareils de l'appelant sur une machine, surcharges
            // de l'élément comprises : ce que `agent.dockerAction` éprouve pour lui.
            assertStepUp: () => assertStepUp(ctx),
            deviceAccess: async (deviceId) => {
                if (!ctx.canFeature('devices')) return 'none';
                const override = (await ctx.itemRestrictions('devices')).get(deviceId);
                return override ?? (ctx.canFeature('devices', 'write') ? 'write' : 'read');
            },
            assertDeviceExtras: async (deviceId, keys) => {
                if (!ctx.canFeature('devices', 'read')) {
                    throw new FeatureError('forbidden', 'Les appareils ne vous sont pas ouverts dans cet espace');
                }
                const restriction = (await ctx.itemRestrictions('devices')).get(deviceId);
                if (restriction === 'none' || restriction === 'read') {
                    throw new FeatureError('forbidden', 'Cet appareil ne prend pas d’ordre de votre part');
                }
                const granted = resolveExtras(
                    moduleManifest('devices')?.extraPermissions,
                    ctx.isOwner,
                    ctx.extrasFor('devices')
                );
                const overrides = (await ctx.itemExtraOverrides('devices')).get(deviceId) ?? {};
                for (const key of keys) {
                    if (!(overrides[key] ?? granted.canExtra(key))) {
                        throw new FeatureError(
                            'forbidden',
                            'Cette permission ne vous est pas accordée sur cet appareil'
                        );
                    }
                }
            }
        }),
        transport: socketTransport(ctx, manifest),
        secrecy: {
            isUnlocked: () => ctx.secure.isUnlocked(),
            isPasswordProtected: () => ctx.secure.isPasswordGated(),
            // Signé par l'hôte, lié à la session de l'appelant et à ce module
            // (l'audience) ; son service le rend contre les codecs de l'appelant.
            ticket: (payload, opts) =>
                signModuleTicket(
                    manifest.id,
                    { userId: ctx.userId, workspaceId: ctx.workspaceId, sessionId: ctx.sessionId, payload },
                    opts?.ttlSeconds ?? 120
                ),
            // Le ticket d'une autre session, d'un autre compte ou d'un autre
            // espace vaut un faux : le geste finit là où il a commencé.
            redeem: async (ticket) => {
                const claims = await verifyModuleTicket(manifest.id, ticket);
                const mine =
                    claims !== null &&
                    claims.sessionId === ctx.sessionId &&
                    claims.userId === ctx.userId &&
                    claims.workspaceId === ctx.workspaceId;
                return mine ? { payload: claims.payload } : null;
            }
        },
        keys: serverKeysOf(ctx.crypt, manifest.id),
        live: {
            publish: (event, payload) => publishFrame(manifest, ctx.workspaceId, event, payload),
            joinCursors: (key, opts) => joinCursors(ctx, manifest, key, opts?.sealed === true),
            leaveCursors: (key) => ctx.live?.revokeCursors(cursorChannelOf(manifest, key)),
            accountChanged: (userId) => accountChanged(ctx.db, manifest, userId),
            pendingChanged: () => adminPending.changed()
        },
        // Le compte visé est le propriétaire de l'espace, pas l'appelant : dans
        // un espace partagé, ce qu'un membre crée pèse sur l'offre de son hôte.
        quota: createQuota(
            ctx.db,
            providers,
            manifest,
            quotaCounter(quotas, repo),
            () => Promise.resolve(ctx.workspace.ownerUserId),
            ctx.logger
        ),
        items: {
            // Liées à la feature du module : un module ne peut pas interroger
            // les restrictions d'une autre.
            restrictions: () => ctx.itemRestrictions(manifest.id),
            assert: (itemId, level) => ctx.assertItem(manifest.id, itemId, level),
            // La surcharge de l'élément prime sur le droit du rôle, dans les
            // deux sens. Pour une garde qui ne couvre qu'une partie d'une
            // commande ; celle qui la couvre entière se déclare en `access`.
            canExtra: async (itemId, key) => {
                const override = (await ctx.itemExtraOverrides(manifest.id)).get(itemId)?.[key];
                return override ?? extras.canExtra(key);
            },
            // Le ménage d'un élément supprimé : projections, restrictions, route
            // de notification, bandeaux masqués et liaisons de projets, qu'aucune
            // clé étrangère ne rattache à sa table. Les liaisons tombent chez lui et dans chaque
            // espace qui le recevait : plus personne n'y voit l'élément.
            forget: async (itemId) => {
                const shares = await ctx.db.itemSharing.sharesOf(manifest.id, itemId, ctx.workspaceId);
                await ctx.db.itemSharing.forgetItem(manifest.id, itemId, ctx.workspaceId);
                const numericItem = Number(itemId);
                const projects = providers.get<ProjectsUsageProvider>(PROJECTS_USAGE_PROVIDER);
                if (projects && Number.isInteger(numericItem)) {
                    for (const workspaceId of new Set([ctx.workspaceId, ...shares.map((s) => s.workspace_id)])) {
                        await projects.detach(manifest.id, numericItem, workspaceId);
                    }
                }
                // Les routes de notification sont à clé numérique : une feature
                // dont les éléments ont un identifiant texte n'en a aucune.
                const routeItemId = Number(itemId);
                if (Number.isInteger(routeItemId)) {
                    await ctx.db.notificationChannels.clearRoute(
                        ctx.workspaceId,
                        manifest.id as NotificationFeature,
                        routeItemId
                    );
                    await ctx.db.hiddenNotices.forgetItem(ctx.workspaceId, manifest.id, routeItemId);
                }
            }
        },
        sharing: {
            scope: async () => {
                // `shareTier: 'never'` dit qu'aucune ligne ne voyage : interroger
                // quand même les projections est une erreur de contrat.
                if (manifest.shareTier === 'never') {
                    throw new FeatureError('forbidden', "Declare a shareTier other than 'never' to read projections");
                }
                const scope = await shareScope(ctx, manifest.id);
                return {
                    foreignIds: scope.foreignIds,
                    homeOf: scope.homeOf,
                    orderOf: scope.orderOf,
                    // Le Cipher de l'app est structurellement un SdkCipher.
                    cipherFor: (itemId) => scope.cipherFor(itemId)
                };
            },
            setOrder: (itemId, order) => ctx.db.itemSharing.setOrder(ctx.workspaceId, manifest.id, itemId, order)
        },
        domains: sdkDomains(ctx.db, manifest, ctx.workspaceId),
        providers,
        audit: (entry) =>
            ctx.audit({
                action: entry.action,
                description: entry.description,
                level: entry.level,
                metadata: entry.metadata ?? null
            }),
        logger: ctx.logger,
        requestId: ctx.requestId,
        progress: (update) => ctx.progress?.(update),
        origins: ORIGINS,
        net: NET
    };
}

/**
 * La voie de poussée d'un module. Deux gardes, et rien d'autre : la capacité
 * déclarée, et le nom de l'événement sous le préfixe du module, la même règle
 * structurelle que ses commandes et ses sujets. La charge n'est pas relue :
 * elle traverse telle quelle, comme celle d'une réponse de commande.
 */
export function publishFrame(
    manifest: FeatureManifest,
    workspaceId: number,
    event: string,
    payload: unknown,
    userIds?: readonly number[]
): void {
    assertLivePublish(manifest);
    if (!event.startsWith(`${manifest.id}.`)) {
        throw new FeatureError('validation', `Event « ${event} » must start with « ${manifest.id}. »`);
    }
    sdkLive().publishFeature(workspaceId, manifest.id, event, payload, userIds);
}

function assertLivePublish(manifest: FeatureManifest): void {
    if (!(manifest.nativeCapabilities ?? []).includes('live.publish')) {
        throw new FeatureError('forbidden', `Module « ${manifest.id} » : declare 'live.publish' in nativeCapabilities`);
    }
}

/** Sous le préfixe du module, comme ses événements : aucun module n'entre dans le canal d'un autre. */
function cursorChannelOf(manifest: FeatureManifest, key: string): string {
    assertLivePublish(manifest);
    const channel = `${manifest.id}:${key}`;
    if (!liveCursorChannelSchema.safeParse(channel).success) {
        throw new FeatureError('validation', `Cursor channel key « ${key} » : 1 to 64 of A-Z a-z 0-9 _ . -`);
    }
    return channel;
}

/** Le pseudo et la couleur voyagent avec le curseur : un pair d'un autre espace ne les connaît pas. */
async function joinCursors(
    ctx: FeatureContext,
    manifest: FeatureManifest,
    key: string,
    sealed: boolean
): Promise<{ channel: string; connId: string } | null> {
    const channel = cursorChannelOf(manifest, key);
    if (!ctx.live) return null;
    const account = await ctx.db.users.findById(ctx.userId);
    if (!account) return null;
    const connId = ctx.live.grantCursors(
        { channel, feature: manifest.id, workspaceId: ctx.workspaceId, name: account.username, sealed },
        account.color
    );
    return connId === null ? null : { channel, connId };
}

/**
 * Le transport du socket appelant : le `monitor` natif, réduit à sa part sync
 * et gardé par la capacité 'agents'. Hors socket (tests), chaque appel lève.
 */
function socketTransport(ctx: FeatureContext, manifest: FeatureManifest): SdkSocketTransport {
    const monitor = (): NonNullable<FeatureContext['monitor']> => {
        if (!(manifest.nativeCapabilities ?? []).includes('agents')) {
            throw new FeatureError('forbidden', "Declare 'agents' in the manifest's nativeCapabilities");
        }
        if (!ctx.monitor) throw new FeatureError('internal', 'Transport indisponible hors socket');
        return ctx.monitor;
    };
    return {
        subscribeSync: (shareIds) => monitor().subscribeSync(ctx.workspaceId, shareIds),
        unsubscribeSync: (shareIds) => monitor().unsubscribeSync(shareIds),
        sendSyncChunk: (payload) => monitor().sendSyncChunk(payload),
        syncChunkBuffered: () => monitor().syncChunkBuffered()
    };
}

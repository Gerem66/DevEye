import {
    maybeFeatureDescriptor,
    WORKSPACE_CAPABILITIES,
    WORKSPACE_FEATURE_IDS,
    workspaceAssignRole,
    workspaceFeatureAccessSet,
    workspaceRoleCreate,
    workspaceRoleDelete,
    workspaceRoleList,
    workspaceRoleSetDefault,
    workspaceRoleUpdate
} from '@deveye/types';
import type { WorkspaceCapability, WorkspaceFeatureGrant, WorkspaceRole, WorkspaceRoleRow } from '@deveye/types';

import { rightsChanged } from '@/Services/memberKeys';
import { invalidateAccess, roleExceeds } from '../_access';
import { validateGrantExtras } from '../_sdk/register';
import { defineFeature, FeatureError, type FeatureContext, type FeatureDefinition } from '../_define';
import { parseJsonArray } from '@/Utils/json';

/** Un espace personnel n'a pas de rôles : son propriétaire y est seul et peut tout. */
function assertShared(ctx: FeatureContext): void {
    if (ctx.workspace.kind === 'personal') {
        throw new FeatureError('validation', 'L’espace personnel n’a pas de rôles');
    }
}

async function toRole(ctx: FeatureContext, row: WorkspaceRoleRow): Promise<WorkspaceRole> {
    return {
        id: row.id,
        name: row.name,
        color: row.color,
        position: row.position,
        capabilities: parseJsonArray<WorkspaceCapability>(row.capabilities),
        features: parseJsonArray<WorkspaceFeatureGrant>(row.features),
        allFeatures: Number(row.all_features) === 1,
        isDefault: Number(row.is_default) === 1,
        memberCount: await ctx.db.workspaceRoles.memberCount(row.id)
    };
}

export const workspaceRoleListFeature: FeatureDefinition<
    typeof workspaceRoleList.command,
    typeof workspaceRoleList.input,
    typeof workspaceRoleList.output
> = defineFeature({
    ...workspaceRoleList,
    handler: async (ctx) => {
        // Volontairement sans capacité requise : tout membre a besoin de
        // connaître ses propres droits pour que l'interface s'y conforme. La
        // liste des rôles n'est pas un secret, leur modification l'est.
        const rows =
            ctx.workspace.kind === 'personal' ? [] : await ctx.db.workspaceRoles.listByWorkspace(ctx.workspaceId);
        return {
            roles: await Promise.all(rows.map((r) => toRole(ctx, r))),
            memberRoles:
                ctx.workspace.kind === 'personal' ? [] : await ctx.db.workspaceRoles.memberRoles(ctx.workspaceId),
            permissions: {
                isOwner: ctx.isOwner,
                capabilities: WORKSPACE_CAPABILITIES.filter((c) => ctx.can(c)),
                features: WORKSPACE_FEATURE_IDS.flatMap<WorkspaceFeatureGrant>((f) => {
                    if (!ctx.canFeature(f)) return [];
                    return [
                        {
                            feature: f,
                            access: ctx.canFeature(f, 'write') ? 'write' : 'read',
                            channels: ctx.canChannels(f),
                            itemPermissions: ctx.canManageItemGrants(f),
                            extras: {}
                        }
                    ];
                }),
                // L'écran des rôles règle la fonctionnalité, pas ses éléments :
                // les surcharges ne lui servent pas, et les envoyer deux fois
                // dans la même session serait du poids pour rien.
                itemOverrides: []
            }
        };
    }
});

export const workspaceRoleCreateFeature: FeatureDefinition<
    typeof workspaceRoleCreate.command,
    typeof workspaceRoleCreate.input,
    typeof workspaceRoleCreate.output
> = defineFeature({
    ...workspaceRoleCreate,
    mutates: true,
    access: { capabilities: ['workspace.roles'] },
    handler: async (ctx, input) => {
        assertShared(ctx);
        validateGrantExtras(input.features);
        const row = await ctx.db.workspaceRoles.create(ctx.workspaceId, {
            name: input.name.trim(),
            color: input.color,
            capabilities: input.capabilities,
            features: input.features,
            allFeatures: input.allFeatures
        });
        ctx.audit({ action: 'workspace.role.create', description: `Rôle créé : « ${row.name} »` });
        return { role: await toRole(ctx, row) };
    }
});

export const workspaceRoleUpdateFeature: FeatureDefinition<
    typeof workspaceRoleUpdate.command,
    typeof workspaceRoleUpdate.input,
    typeof workspaceRoleUpdate.output
> = defineFeature({
    ...workspaceRoleUpdate,
    mutates: true,
    // Identité et droits d'un rôle relèvent de la même capacité : un écran,
    // une règle ; deux capacités pour un même formulaire produiraient des
    // demi-refus illisibles.
    access: { capabilities: ['workspace.roles'] },
    handler: async (ctx, input) => {
        assertShared(ctx);
        validateGrantExtras(input.features);
        const row = await ctx.db.workspaceRoles.update(input.roleId, ctx.workspaceId, {
            name: input.name.trim(),
            color: input.color,
            capabilities: input.capabilities,
            features: input.features,
            allFeatures: input.allFeatures
        });
        if (!row) throw new FeatureError('not_found', 'Rôle introuvable');

        // Les droits de tous ceux qui portent ce rôle viennent de changer.
        invalidateAccess();
        await rightsChanged(ctx.db, ctx.live, ctx.workspaceId);
        await ctx.live?.resync(ctx.db, ctx.workspaceId);

        ctx.audit({
            action: 'workspace.role.update',
            level: 'warning',
            description: `Rôle modifié : « ${row.name} »`
        });
        return { role: await toRole(ctx, row) };
    }
});

export const workspaceRoleDeleteFeature: FeatureDefinition<
    typeof workspaceRoleDelete.command,
    typeof workspaceRoleDelete.input,
    typeof workspaceRoleDelete.output
> = defineFeature({
    ...workspaceRoleDelete,
    mutates: true,
    access: { capabilities: ['workspace.roles'] },
    handler: async (ctx, input) => {
        assertShared(ctx);
        const row = await ctx.db.workspaceRoles.findById(input.roleId, ctx.workspaceId);
        if (!row) throw new FeatureError('not_found', 'Rôle introuvable');

        // Refus explicite : supprimer un rôle porté retirerait silencieusement
        // l'accès à ses membres, et la FK en `SET NULL` ne l'empêche pas.
        const members = await ctx.db.workspaceRoles.memberCount(row.id);
        if (members > 0) {
            throw new FeatureError(
                'conflict',
                `${members} membre(s) portent ce rôle. Attribuez-leur un autre rôle avant de le supprimer.`
            );
        }

        await ctx.db.workspaceRoles.delete(row.id, ctx.workspaceId);
        ctx.audit({
            action: 'workspace.role.delete',
            level: 'warning',
            description: `Rôle supprimé : « ${row.name} »`
        });
        return { roleId: row.id };
    }
});

export const workspaceRoleSetDefaultFeature: FeatureDefinition<
    typeof workspaceRoleSetDefault.command,
    typeof workspaceRoleSetDefault.input,
    typeof workspaceRoleSetDefault.output
> = defineFeature({
    ...workspaceRoleSetDefault,
    mutates: true,
    access: { capabilities: ['workspace.roles'] },
    handler: async (ctx, input) => {
        assertShared(ctx);
        const row = await ctx.db.workspaceRoles.findById(input.roleId, ctx.workspaceId);
        if (!row) throw new FeatureError('not_found', 'Rôle introuvable');
        await ctx.db.workspaceRoles.setDefault(ctx.workspaceId, row.id);
        ctx.audit({
            action: 'workspace.role.setDefault',
            description: `Rôle par défaut : « ${row.name} »`
        });
        return { roleId: row.id };
    }
});

export const workspaceFeatureAccessSetFeature: FeatureDefinition<
    typeof workspaceFeatureAccessSet.command,
    typeof workspaceFeatureAccessSet.input,
    typeof workspaceFeatureAccessSet.output
> = defineFeature({
    ...workspaceFeatureAccessSet,
    mutates: true,
    access: { capabilities: ['workspace.roles'] },
    handler: async (ctx, input) => {
        assertShared(ctx);
        const { feature } = input;
        const descriptor = maybeFeatureDescriptor(feature);
        if (!descriptor) throw new FeatureError('not_found', 'Fonctionnalité introuvable');

        const rows = await ctx.db.workspaceRoles.listByWorkspace(ctx.workspaceId);
        const targets = input.grants.map(({ roleId, access }) => {
            const row = rows.find((r) => r.id === roleId);
            if (!row) throw new FeatureError('not_found', 'Rôle introuvable');
            return { row, access };
        });
        const changed: WorkspaceRoleRow[] = [];
        for (const { row, access } of targets) {
            if (Number(row.all_features) === 1) continue;
            const grants = parseJsonArray<WorkspaceFeatureGrant>(row.features);
            const held = grants.find((g) => g.feature === feature);
            if (held?.access === 'write' || held?.access === access) continue;
            const next = held
                ? grants.map((g) => (g.feature === feature ? { ...g, access } : g))
                : [...grants, { feature, access, channels: false, itemPermissions: false, extras: {} }];
            await ctx.db.workspaceRoles.setFeatures(row.id, ctx.workspaceId, next);
            changed.push(row);
        }

        if (changed.length > 0) {
            invalidateAccess();
            await rightsChanged(ctx.db, ctx.live, ctx.workspaceId);
            await ctx.live?.resync(ctx.db, ctx.workspaceId);
            ctx.audit({
                action: 'workspace.role.update',
                level: 'warning',
                description: `Accès à ${descriptor.label} ouvert aux rôles ${changed.map((r) => `« ${r.name} »`).join(', ')}`,
                metadata: { feature, roleIds: changed.map((r) => r.id) }
            });
        }
        return { roleIds: changed.map((r) => r.id) };
    }
});

export const workspaceAssignRoleFeature: FeatureDefinition<
    typeof workspaceAssignRole.command,
    typeof workspaceAssignRole.input,
    typeof workspaceAssignRole.output
> = defineFeature({
    ...workspaceAssignRole,
    mutates: true,
    access: { capabilities: ['workspace.members'] },
    handler: async (ctx, input) => {
        assertShared(ctx);
        if (input.userId === ctx.workspace.ownerUserId) {
            throw new FeatureError(
                'validation',
                'Le propriétaire a tous les droits par construction : lui attribuer un rôle n’aurait aucun effet.'
            );
        }
        // Gérer les membres n'est pas gouverner les rôles : sans ce second
        // titre, se réattribuer un rôle reviendrait à choisir ses droits.
        if (input.userId === ctx.userId && !ctx.isOwner && !ctx.can('workspace.roles')) {
            throw new FeatureError('forbidden', 'Votre propre rôle ne se change pas sans gouverner les rôles');
        }
        if (!(await ctx.db.workspaceMembers.isMember(input.userId, ctx.workspaceId))) {
            throw new FeatureError('not_found', 'Ce compte n’est pas membre de l’espace');
        }
        const role = input.roleId === null ? null : await ctx.db.workspaceRoles.findById(input.roleId, ctx.workspaceId);
        if (input.roleId !== null && !role) throw new FeatureError('not_found', 'Rôle introuvable');
        if (role && !ctx.can('workspace.roles') && roleExceeds(ctx, role)) {
            throw new FeatureError('forbidden', 'Ce rôle accorde plus que le vôtre : attribution refusée');
        }

        await ctx.db.workspaceRoles.assign(input.userId, ctx.workspaceId, input.roleId);
        invalidateAccess();
        await rightsChanged(ctx.db, ctx.live, ctx.workspaceId);
        await ctx.live?.resync(ctx.db, ctx.workspaceId);

        ctx.audit({
            action: 'workspace.member.setRole',
            level: 'warning',
            description: input.roleId === null ? 'Rôle retiré à un membre' : 'Rôle attribué à un membre',
            metadata: { targetUserId: input.userId, roleId: input.roleId }
        });
        return { userId: input.userId, roleId: input.roleId };
    }
});

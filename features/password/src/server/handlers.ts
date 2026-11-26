import { sealedKid } from '@deveye/types/crypto';
import { defineSdkFeature, FeatureError } from '@deveye/types/sdk/server';

import { passwordAdd, passwordCount, passwordDelete, passwordEdit, passwordList } from '../contracts/commands';
import { assertUnlocked, WRITE, type Ctx } from './_shared';

/**
 * Coffre de mots de passe, scopé à l'espace actif : l'appartenance est déjà
 * vérifiée par le dispatcheur, les handlers filtrent sur `ctx.workspaceId`.
 * Chaque entrée est une cellule que le navigateur a scellée : rien ici ne
 * l'ouvre.
 */
export const passwordHandlers = [
    defineSdkFeature({
        ...passwordList,
        handler: async (ctx: Ctx) => {
            await assertUnlocked(ctx);
            const rows = await ctx.repo.listByWorkspace(ctx.workspaceId);
            return {
                entries: rows.map((row) => ({
                    id: row.id,
                    sealed: sealedKid(row.content) === null ? null : row.content
                }))
            };
        }
    }),
    defineSdkFeature({
        ...passwordCount,
        handler: async (ctx: Ctx) => ({ count: await ctx.repo.countByWorkspace(ctx.workspaceId) })
    }),
    defineSdkFeature({
        ...passwordAdd,
        mutates: true,
        access: WRITE,
        handler: async (ctx: Ctx, input) => {
            await assertUnlocked(ctx);
            await ctx.clientTier.assertFresh(input.sealed);
            const row = await ctx.repo.create({
                userId: ctx.userId,
                workspaceId: ctx.workspaceId,
                content: input.sealed
            });
            ctx.audit({
                action: 'password.create',
                description: 'Mot de passe enregistré',
                metadata: { passwordId: row.id }
            });
            return { passwordId: row.id };
        }
    }),
    defineSdkFeature({
        ...passwordEdit,
        mutates: true,
        access: WRITE,
        handler: async (ctx: Ctx, input) => {
            await assertUnlocked(ctx);
            await ctx.clientTier.assertFresh(input.sealed);
            const updated = await ctx.repo.update(input.passwordId, ctx.workspaceId, input.sealed);
            if (!updated) throw new FeatureError('not_found', 'Password not found');
            ctx.audit({
                action: 'password.edit',
                description: 'Mot de passe modifié',
                metadata: { passwordId: input.passwordId }
            });
            return { passwordId: input.passwordId };
        }
    }),
    defineSdkFeature({
        ...passwordDelete,
        mutates: true,
        access: WRITE,
        handler: async (ctx: Ctx, input) => {
            const deleted = await ctx.repo.delete(input.passwordId, ctx.workspaceId);
            if (!deleted) throw new FeatureError('not_found', 'Password not found');
            ctx.audit({
                action: 'password.delete',
                level: 'warning',
                description: 'Mot de passe supprimé',
                metadata: { passwordId: input.passwordId }
            });
            return { passwordId: input.passwordId };
        }
    })
];

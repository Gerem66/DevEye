import { userDeleteAccount } from '@deveye/types';

import { defineFeature, FeatureError, type FeatureDefinition } from '../_define';
import { assertAccountPassword } from '../_password';
import { deleteUserEverywhere } from '../_users';

/**
 * Le titulaire supprime son compte. Son mot de passe est prouvé de nouveau,
 * avec le même compteur d'essais que son changement : une session volée ne
 * suffit pas à tout effacer.
 */
export const userDeleteAccountFeature: FeatureDefinition<
    typeof userDeleteAccount.command,
    typeof userDeleteAccount.input,
    typeof userDeleteAccount.output
> = defineFeature({
    ...userDeleteAccount,
    mutates: true,
    access: { scope: 'account' },
    handler: async (ctx, input) => {
        const row = await ctx.db.users.findById(ctx.userId);
        if (!row) throw new FeatureError('not_found', 'Compte introuvable');

        await assertAccountPassword(ctx, input.proof, {
            action: 'user.deleteSelf_failed',
            category: 'user',
            description: 'Suppression du compte refusée : mot de passe incorrect'
        });
        if (row.role === 'admin' && (await ctx.db.users.listAdminIds()).length <= 1) {
            throw new FeatureError('forbidden', 'Le dernier administrateur du site ne peut pas supprimer son compte');
        }

        // La socket qui porte cette commande est celle du compte : fermée dans
        // le handler, elle emporterait la réponse. Un tour de boucle plus tard,
        // la réponse est partie ; les sessions, elles, sont déjà oubliées.
        const live = ctx.live;
        await deleteUserEverywhere(
            {
                db: ctx.db,
                live: live && {
                    evictEverywhere: (userId) => live.evictEverywhere(userId),
                    evictRoom: (workspaceId) => live.evictRoom(workspaceId),
                    userChanged: (...args) => live.userChanged(...args),
                    closeSessionsOf: (userId) => setImmediate(() => live.closeSessionsOf(userId))
                }
            },
            ctx.userId,
            { userId: ctx.userId, workspaceId: ctx.workspaceId }
        );

        ctx.audit({
            action: 'user.deleteSelf',
            level: 'critical',
            category: 'user',
            description: `Compte supprimé par son titulaire : « ${row.username} », avec tous ses espaces`
        });
        return { ok: true };
    }
});

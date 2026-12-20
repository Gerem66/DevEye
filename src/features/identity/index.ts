import { identityCreate, identityMembers, identityMine } from '@deveye/types';

import { staleKeys } from '@/Services/clientKeys';
import { accountIdentity, addIdentity, announceIdentity } from '@/Services/identityKeys';
import { defineFeature, FeatureError, type FeatureDefinition } from '../_define';

/**
 * La paire de clés d'un compte : ce pour quoi un autre compte scelle. Voir
 * `Services/identityKeys.ts` pour ce que les gestes sur le compte (mot de
 * passe, récupération) en font.
 */

export const identityMineFeature: FeatureDefinition<
    typeof identityMine.command,
    typeof identityMine.input,
    typeof identityMine.output
> = defineFeature({
    ...identityMine,
    access: { scope: 'account' },
    handler: async (ctx) => ({ userId: ctx.userId, identity: await accountIdentity(ctx.db, ctx.userId) })
});

export const identityCreateFeature: FeatureDefinition<
    typeof identityCreate.command,
    typeof identityCreate.input,
    typeof identityCreate.output
> = defineFeature({
    ...identityCreate,
    mutates: true,
    access: { scope: 'account' },
    handler: async (ctx, input) => {
        const row = await ctx.secretKeys.ensureRow(ctx.userId);
        if (!ctx.secretKeys.isPasswordWrapped(row)) {
            throw new FeatureError(
                'conflict',
                "Sans chiffrement par mot de passe, un compte n'a pas de paire de clés : le serveur en garderait la moitié privée"
            );
        }
        // La paire dit qui est ce compte aux autres : seule une session qui a
        // donné le mot de passe peut la poser.
        if (!(await ctx.secure.isUnlockedPassive())) {
            throw new FeatureError('locked', 'Password encryption is locked; unlock with your password');
        }
        await addIdentity(ctx.db, ctx.userId, input);
        await announceIdentity(ctx.db, ctx.live, ctx.userId);
        ctx.audit({
            action: 'identity.create',
            description: 'Paire de clés du compte créée',
            metadata: { recoveryCopy: input.recoveryWrapped !== undefined }
        });
        const identity = await accountIdentity(ctx.db, ctx.userId);
        if (!identity) throw staleKeys();
        return { identity };
    }
});

export const identityMembersFeature: FeatureDefinition<
    typeof identityMembers.command,
    typeof identityMembers.input,
    typeof identityMembers.output
> = defineFeature({
    ...identityMembers,
    handler: async (ctx) => ({
        members: (await ctx.db.userIdentityKeys.publicKeysOfMembers(ctx.workspaceId)).map((row) => ({
            userId: row.user_id,
            publicKey: row.public_key
        }))
    })
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const identityFeatures: FeatureDefinition<string, any, any>[] = [
    identityMineFeature,
    identityCreateFeature,
    identityMembersFeature
];

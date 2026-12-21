import { identityCreate, identityMembers, identityMine, identityPinsSet, identityReplace } from '@deveye/types';

import { staleKeys } from '@/Services/clientKeys';
import {
    accountIdentity,
    addIdentity,
    announceIdentity,
    keyPins,
    replaceIdentity,
    setKeyPins
} from '@/Services/identityKeys';
import { forgetCopiesOf } from '@/Services/memberKeys';
import { defineFeature, FeatureError, type FeatureContext, type FeatureDefinition } from '../_define';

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
    handler: async (ctx) => ({
        userId: ctx.userId,
        identity: await accountIdentity(ctx.db, ctx.userId),
        pins: await keyPins(ctx.db, ctx.userId)
    })
});

/**
 * La paire dit qui est ce compte aux autres, et ce qu'il retient de leurs clés
 * décide de ce qu'il leur scelle : seule une session qui a donné le mot de
 * passe y touche.
 */
async function assertUnlocked(ctx: FeatureContext): Promise<void> {
    if (!(await ctx.secure.isUnlockedPassive())) {
        throw new FeatureError('locked', 'Password encryption is locked; unlock with your password');
    }
}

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
        await assertUnlocked(ctx);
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

export const identityReplaceFeature: FeatureDefinition<
    typeof identityReplace.command,
    typeof identityReplace.input,
    typeof identityReplace.output
> = defineFeature({
    ...identityReplace,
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
        await assertUnlocked(ctx);
        await ctx.db.transaction(async (tx) => {
            await replaceIdentity(tx, ctx.userId, input);
            // Scellés pour l'ancienne paire, ses exemplaires ne s'ouvrent plus : un détenteur lui en refera.
            await forgetCopiesOf(tx, ctx.userId);
        });
        await announceIdentity(ctx.db, ctx.live, ctx.userId);
        ctx.audit({
            action: 'identity.replace',
            level: 'warning',
            description: 'Paire de clés du compte remplacée',
            metadata: { recoveryCopy: input.recoveryWrapped !== undefined }
        });
        const identity = await accountIdentity(ctx.db, ctx.userId);
        if (!identity) throw staleKeys();
        return { identity };
    }
});

export const identityPinsSetFeature: FeatureDefinition<
    typeof identityPinsSet.command,
    typeof identityPinsSet.input,
    typeof identityPinsSet.output
> = defineFeature({
    ...identityPinsSet,
    mutates: true,
    access: { scope: 'account' },
    handler: async (ctx, input) => {
        await assertUnlocked(ctx);
        return { revision: await setKeyPins(ctx.db, ctx.userId, input.sealed, input.revision) };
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
    identityReplaceFeature,
    identityPinsSetFeature,
    identityMembersFeature
];

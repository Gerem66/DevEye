import { clientKeysCreate, clientKeysMine, clientKeysWorkspace } from '@deveye/types';

import { addWrappedClientKey, listClientKeys, listWorkspaceClientKeys } from '@/Services/clientKeys';
import { defineFeature, FeatureError, type FeatureContext, type FeatureDefinition } from '../_define';

/**
 * Les clés du navigateur : ce que l'appareil du compte tire, emballe et garde
 * en mémoire, et que le serveur ne fait que ranger. Voir `Services/clientKeys.ts`
 * pour ce que les gestes sur le compte (mot de passe, récupération) en font.
 */

async function mine(ctx: FeatureContext) {
    const row = await ctx.secretKeys.ensureRow(ctx.userId);
    return listClientKeys(ctx.db, ctx.crypt, ctx.userId, ctx.secretKeys.isPasswordWrapped(row));
}

export const clientKeysMineFeature: FeatureDefinition<
    typeof clientKeysMine.command,
    typeof clientKeysMine.input,
    typeof clientKeysMine.output
> = defineFeature({
    ...clientKeysMine,
    access: { scope: 'account' },
    handler: async (ctx) => ({ userId: ctx.userId, keys: await mine(ctx) })
});

export const clientKeysCreateFeature: FeatureDefinition<
    typeof clientKeysCreate.command,
    typeof clientKeysCreate.input,
    typeof clientKeysCreate.output
> = defineFeature({
    ...clientKeysCreate,
    mutates: true,
    access: { scope: 'account' },
    handler: async (ctx, input) => {
        const row = await ctx.secretKeys.ensureRow(ctx.userId);
        if (!ctx.secretKeys.isPasswordWrapped(row)) {
            throw new FeatureError(
                'conflict',
                "Sans chiffrement par mot de passe, c'est le serveur qui tire cette clé"
            );
        }
        // Une clé neuve met la précédente en retrait : seule une session qui a
        // donné le mot de passe peut le décider.
        if (!(await ctx.secure.isUnlockedPassive())) {
            throw new FeatureError('locked', 'Password encryption is locked; unlock with your password');
        }
        await ctx.db.transaction((tx) => addWrappedClientKey(tx, ctx.userId, input));
        ctx.audit({
            action: 'clientKeys.create',
            description: 'Clé de chiffrement du navigateur créée',
            metadata: { kid: input.kid, recoveryCopy: input.recoveryWrapped !== undefined }
        });
        return { keys: await mine(ctx) };
    }
});

export const clientKeysWorkspaceFeature: FeatureDefinition<
    typeof clientKeysWorkspace.command,
    typeof clientKeysWorkspace.input,
    typeof clientKeysWorkspace.output
> = defineFeature({
    ...clientKeysWorkspace,
    handler: async (ctx) => {
        // Un espace personnel est sous les clés de son propriétaire : `clientKeys.mine`.
        if (ctx.workspace.kind !== 'shared') return { keys: [] };
        return { keys: await listWorkspaceClientKeys(ctx.db, ctx.crypt, ctx.workspaceId) };
    }
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const clientKeysFeatures: FeatureDefinition<string, any, any>[] = [
    clientKeysMineFeature,
    clientKeysCreateFeature,
    clientKeysWorkspaceFeature
];

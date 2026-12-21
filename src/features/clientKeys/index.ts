import {
    clientKeysCreate,
    clientKeysDrop,
    clientKeysExport,
    clientKeysMine,
    clientKeysPending,
    clientKeysReseal,
    clientKeysStale,
    clientKeysWorkspace,
    type LiveTopic
} from '@deveye/types';

import { ownedWorkspaces } from '@/Services/accountExport/folders';
import { safeSegment } from '@/Services/accountExport/names';
import {
    addWrappedClientKey,
    listClientKeys,
    listWorkspaceClientKeys,
    lostClientKids,
    lostWorkspaceKids
} from '@/Services/clientKeys';
import {
    featuresOfRefs,
    issueResealTicket,
    pendingCells,
    redeemResealTicket,
    remainingUnder,
    resealCells,
    stalePage,
    tierKeysOf,
    unheldPage,
    type ExportCell
} from '@/Services/clientTier';
import { defineFeature, FeatureError, type FeatureContext, type FeatureDefinition } from '../_define';
import { clientCellExportPath, exportedClientCells, moduleClientCells } from '../_sdk/register';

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
    handler: async (ctx) => ({
        userId: ctx.userId,
        keys: await mine(ctx),
        lost: await lostClientKids(ctx.db, ctx.userId)
    })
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
        if (ctx.workspace.kind !== 'shared') return { keys: [], lost: [] };
        return {
            keys: await listWorkspaceClientKeys(ctx.db, ctx.crypt, ctx.workspaceId),
            lost: await lostWorkspaceKids(ctx.db, ctx.workspaceId)
        };
    }
});

/**
 * Ce qui suit regarde l'étage navigateur de l'espace personnel de l'appelant,
 * le seul que ses propres clés scellent : celui d'un espace partagé est sous
 * une clé que le serveur garde, et qu'il convertit lui-même au démarrage.
 */
const tierOf = (ctx: FeatureContext) => tierKeysOf(ctx.db, ctx.crypt, ctx.workspace);

export const clientKeysPendingFeature: FeatureDefinition<
    typeof clientKeysPending.command,
    typeof clientKeysPending.input,
    typeof clientKeysPending.output
> = defineFeature({
    ...clientKeysPending,
    access: { scope: 'account' },
    handler: async (ctx) => pendingCells(ctx.db.queryable, moduleClientCells(), ctx.workspaceId, await tierOf(ctx))
});

export const clientKeysStaleFeature: FeatureDefinition<
    typeof clientKeysStale.command,
    typeof clientKeysStale.input,
    typeof clientKeysStale.output
> = defineFeature({
    ...clientKeysStale,
    access: { scope: 'account' },
    handler: async (ctx, input) => {
        // Même pour des cellules déjà scellées : la page donne le droit de les réécrire.
        if (!(await ctx.secure.isUnlocked())) {
            throw new FeatureError('locked', 'Password encryption is locked; unlock with your password');
        }
        const page = await stalePage(
            ctx.db.queryable,
            moduleClientCells(),
            ctx.workspaceId,
            await tierOf(ctx),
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

export const clientKeysResealFeature: FeatureDefinition<
    typeof clientKeysReseal.command,
    typeof clientKeysReseal.input,
    typeof clientKeysReseal.output
> = defineFeature({
    ...clientKeysReseal,
    access: { scope: 'account' },
    handler: async (ctx, input) => {
        redeemResealTicket(
            input.ticket,
            ctx.userId,
            ctx.sessionId,
            input.cells.map((cell) => cell.ref)
        );
        const written = await resealCells(
            ctx.db.queryable,
            moduleClientCells(),
            ctx.workspaceId,
            await tierOf(ctx),
            input.cells
        );
        if (written > 0) {
            // Les autres onglets du compte tiennent encore les cellules d'avant : ces fonctionnalités se relisent.
            const refs = input.cells.map((cell) => cell.ref);
            ctx.live?.changed(ctx.workspaceId, featuresOfRefs(moduleClientCells(), refs) as LiveTopic[], ctx.userId);
            ctx.audit({
                action: 'clientKeys.reseal',
                description: 'Données rescellées par le navigateur sous sa clé courante',
                metadata: { cells: written }
            });
        }
        return { written };
    }
});

export const clientKeysDropFeature: FeatureDefinition<
    typeof clientKeysDrop.command,
    typeof clientKeysDrop.input,
    typeof clientKeysDrop.output
> = defineFeature({
    ...clientKeysDrop,
    mutates: true,
    access: { scope: 'account' },
    handler: async (ctx, input) => {
        const key = (await ctx.db.userClientKeys.list(ctx.userId)).find((row) => row.kid === input.kid);
        if (!key || key.state === 'lost') return { keys: await mine(ctx) };
        if (key.state !== 'retiring') {
            throw new FeatureError('conflict', 'Cette clé de chiffrement sert encore');
        }
        const remaining = await remainingUnder(ctx.db.queryable, moduleClientCells(), ctx.workspaceId, input.kid);
        if (remaining > 0) {
            throw new FeatureError('conflict', 'Des données sont encore scellées sous cette clé', { remaining });
        }
        await ctx.db.userClientKeys.remove(ctx.userId, input.kid);
        ctx.audit({
            action: 'clientKeys.drop',
            description: 'Clé de chiffrement du navigateur retirée : plus rien n’est scellé dessous',
            metadata: { kid: input.kid, wasHeld: key.escrow !== null }
        });
        return { keys: await mine(ctx) };
    }
});

/** Les cellules d'une page de l'export, chacune sous le fichier de l'archive qui l'a laissée vide, dans le dossier de son espace. */
export const exportedCells = (folder: string, cells: readonly ExportCell[]) =>
    cells.map(({ cell, key, sealed }) => {
        const place = clientCellExportPath(cell);
        return {
            path: `${folder}/${safeSegment(place.folder)}/${place.file}`,
            key: Object.fromEntries(cell.key.map((column, i) => [column, key[i]])),
            column: cell.column,
            json: place.json,
            feature: cell.feature,
            label: cell.label,
            sealed
        };
    });

export const clientKeysExportFeature: FeatureDefinition<
    typeof clientKeysExport.command,
    typeof clientKeysExport.input,
    typeof clientKeysExport.output
> = defineFeature({
    ...clientKeysExport,
    access: { scope: 'account' },
    handler: async (ctx, input) => {
        const page = await unheldPage(
            ctx.db.queryable,
            exportedClientCells(),
            ctx.workspaceId,
            await tierOf(ctx),
            input.after
        );
        const owned = await ownedWorkspaces(ctx.db.queryable, ctx.userId);
        const folder = owned.find((workspace) => workspace.id === ctx.workspaceId)?.folder;
        if (folder === undefined) throw new FeatureError('not_found', 'Espace personnel introuvable');
        return { next: page.next, cells: exportedCells(folder, page.cells) };
    }
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const clientKeysFeatures: FeatureDefinition<string, any, any>[] = [
    clientKeysMineFeature,
    clientKeysCreateFeature,
    clientKeysWorkspaceFeature,
    clientKeysPendingFeature,
    clientKeysStaleFeature,
    clientKeysResealFeature,
    clientKeysDropFeature,
    clientKeysExportFeature
];

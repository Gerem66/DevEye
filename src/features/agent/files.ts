import {
    AGENT_FILES_ANALYZE,
    AGENT_FILES_CHANNEL_PROBE,
    AGENT_FILES_DOWNLOAD,
    AGENT_FILES_LIST,
    AGENT_FILES_PUT,
    AGENT_FILES_SEARCH,
    agentFilesAnalyze,
    agentFilesDownload,
    agentFilesList,
    agentFilesMutate,
    agentFilesPut,
    agentFilesSearch
} from '@deveye/types';

import { authorizeReachableDevice } from '@/agent/authorize';
import { defineFeature, FeatureError, type FeatureContext, type FeatureDefinition } from '../_define';
import { openDeviceChannel } from './channel';

/**
 * File explorer commands for a device. Needs the `files` permission on Appareils
 * + agent online. Listing, analysing, searching, downloading and writing a file
 * each open an encrypted channel to the agent: what the machine reads or
 * receives travels as `chan.data` frames this server relays and cannot read. The
 * path stays in clear, and every op that reads or writes one is audited.
 */

/** Ouvre le canal d'un ordre de fichier : le chemin part en clair, lié à la poignée de main. */
async function fileChannel(
    ctx: FeatureContext,
    input: { deviceId: string; channelId: string; path: string; opening: string },
    command: string,
    action: string,
    label: string
): Promise<{ answer: string }> {
    const row = await authorizeReachableDevice(ctx, input.deviceId, { control: true });
    return openDeviceChannel(ctx, row, {
        probe: AGENT_FILES_CHANNEL_PROBE,
        extra: 'files',
        command,
        payload: { channelId: input.channelId, path: input.path, opening: input.opening },
        audit: {
            action,
            description: `${label} sur « ${row.name} » : ${input.path}`,
            metadata: { deviceId: row.id, ownerId: row.owner_id, path: input.path }
        }
    });
}

const FILES = { feature: 'devices', extras: ['files'], item: 'deviceId' } as const;

export const agentFilesListFeature: FeatureDefinition<
    typeof agentFilesList.command,
    typeof agentFilesList.input,
    typeof agentFilesList.output
> = defineFeature({
    ...agentFilesList,
    access: FILES,
    handler: (ctx, input) => fileChannel(ctx, input, AGENT_FILES_LIST, 'agent.filesList', 'Parcours')
});

export const agentFilesAnalyzeFeature: FeatureDefinition<
    typeof agentFilesAnalyze.command,
    typeof agentFilesAnalyze.input,
    typeof agentFilesAnalyze.output
> = defineFeature({
    ...agentFilesAnalyze,
    access: FILES,
    handler: (ctx, input) => fileChannel(ctx, input, AGENT_FILES_ANALYZE, 'agent.filesAnalyze', 'Analyse')
});

/** Le filtre voyage scellé dans l'ouverture : le journal ne garde que le dossier fouillé. */
export const agentFilesSearchFeature: FeatureDefinition<
    typeof agentFilesSearch.command,
    typeof agentFilesSearch.input,
    typeof agentFilesSearch.output
> = defineFeature({
    ...agentFilesSearch,
    access: FILES,
    handler: (ctx, input) => fileChannel(ctx, input, AGENT_FILES_SEARCH, 'agent.filesSearch', 'Recherche')
});

/** French label per mutation, for the audit description. */
const MUTATE_LABELS: Record<string, string> = {
    delete: 'Suppression',
    mkdir: 'Création de dossier',
    rename: 'Renommage'
};

export const agentFilesMutateFeature: FeatureDefinition<
    typeof agentFilesMutate.command,
    typeof agentFilesMutate.input,
    typeof agentFilesMutate.output
> = defineFeature({
    ...agentFilesMutate,
    access: { feature: 'devices', extras: ['files'], item: 'deviceId' },
    handler: async (ctx, input) => {
        const row = await authorizeReachableDevice(ctx, input.deviceId, { control: true });
        const ok = ctx.monitor?.requestFilesMutate(row.id, {
            opId: input.opId,
            op: input.op,
            path: input.path,
            dest: input.dest
        });
        if (!ok) throw new FeatureError('conflict', 'Agent hors ligne');
        ctx.audit({
            action: 'agent.filesMutate',
            level: input.op === 'delete' ? 'warning' : 'info',
            description: `${MUTATE_LABELS[input.op]} sur « ${row.name} » : ${input.path}${input.dest ? ` → ${input.dest}` : ''}`,
            metadata: {
                deviceId: row.id,
                ownerId: row.owner_id,
                op: input.op,
                path: input.path,
                dest: input.dest ?? null
            }
        });
        return { ok: true };
    }
});

export const agentFilesDownloadFeature: FeatureDefinition<
    typeof agentFilesDownload.command,
    typeof agentFilesDownload.input,
    typeof agentFilesDownload.output
> = defineFeature({
    ...agentFilesDownload,
    access: FILES,
    handler: (ctx, input) => fileChannel(ctx, input, AGENT_FILES_DOWNLOAD, 'agent.filesDownload', 'Téléchargement')
});

export const agentFilesPutFeature: FeatureDefinition<
    typeof agentFilesPut.command,
    typeof agentFilesPut.input,
    typeof agentFilesPut.output
> = defineFeature({
    ...agentFilesPut,
    access: FILES,
    handler: (ctx, input) => fileChannel(ctx, input, AGENT_FILES_PUT, 'agent.filesUpload', 'Téléversement')
});

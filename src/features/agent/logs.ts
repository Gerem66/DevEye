import {
    AGENT_LOG_QUERY,
    AGENT_LOG_SOURCES,
    AGENT_LOGS_CHANNEL_PROBE,
    agentLogQuery,
    agentLogSources
} from '@deveye/types';

import { authorizeReachableDevice } from '@/agent/authorize';
import { defineFeature, type FeatureDefinition } from '../_define';
import { openDeviceChannel } from './channel';

/**
 * Les journaux d'un appareil : la permission `logs` d'Appareils, et un agent
 * en ligne. Chaque commande ouvre un canal chiffré vers l'agent : la liste des
 * sources, la requête (sa source, son filtre, sa fenêtre) et les lignes
 * voyagent en trames `chan.data` que ce serveur relaie sans pouvoir les lire.
 * Rien n'est conservé ici.
 */

const LOGS = { feature: 'devices', extras: ['logs'], item: 'deviceId' } as const;

/**
 * Une lecture se note au journal une fois par session et par appareil sur
 * cette durée : la source et la page voyagent scellées, rien ne distingue ici
 * une page de la suivante.
 */
export const LOG_AUDIT_EVERY_MS = 10 * 60_000;
const LOG_AUDIT_KEYS_MAX = 5000;

/** Retient quelles lectures ont déjà laissé leur ligne, et depuis quand. */
export function createReadAudit(everyMs: number, keysMax: number) {
    const last = new Map<string, number>();
    return {
        /** Vrai quand cette lecture doit laisser sa ligne : elle est alors retenue. */
        due(key: string, now: number): boolean {
            const at = last.get(key);
            if (at !== undefined && now - at < everyMs) return false;
            if (last.size >= keysMax) {
                for (const [k, t] of last) if (now - t >= everyMs) last.delete(k);
                // Tout est récent : mieux vaut une ligne en double qu'une table sans plafond.
                if (last.size >= keysMax) last.clear();
            }
            last.set(key, now);
            return true;
        }
    };
}

const readAudit = createReadAudit(LOG_AUDIT_EVERY_MS, LOG_AUDIT_KEYS_MAX);

/** L'inventaire des sources ne lit aucun journal : il ne demande pas de reconfirmation et ne se note pas. */
export const agentLogSourcesFeature: FeatureDefinition<
    typeof agentLogSources.command,
    typeof agentLogSources.input,
    typeof agentLogSources.output
> = defineFeature({
    ...agentLogSources,
    access: LOGS,
    handler: async (ctx, input) => {
        const row = await authorizeReachableDevice(ctx, input.deviceId);
        return openDeviceChannel(ctx, row, {
            probe: AGENT_LOGS_CHANNEL_PROBE,
            extra: 'logs',
            command: AGENT_LOG_SOURCES,
            payload: { channelId: input.channelId, opening: input.opening },
            audit: () => null
        });
    }
});

export const agentLogQueryFeature: FeatureDefinition<
    typeof agentLogQuery.command,
    typeof agentLogQuery.input,
    typeof agentLogQuery.output
> = defineFeature({
    ...agentLogQuery,
    access: LOGS,
    handler: async (ctx, input) => {
        const row = await authorizeReachableDevice(ctx, input.deviceId, { control: true });
        return openDeviceChannel(ctx, row, {
            probe: AGENT_LOGS_CHANNEL_PROBE,
            extra: 'logs',
            command: AGENT_LOG_QUERY,
            payload: { channelId: input.channelId, opening: input.opening },
            audit: () =>
                readAudit.due(`${ctx.sessionId}:${row.id}`, Date.now())
                    ? {
                          action: 'agent.logQuery',
                          description: `Lecture des journaux sur « ${row.name} »`,
                          metadata: { deviceId: row.id, ownerId: row.owner_id }
                      }
                    : null
        });
    }
});

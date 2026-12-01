import {
    AGENT_LOG_QUERY,
    AGENT_LOG_SOURCES,
    deviceLogLineSchema,
    deviceLogQuerySchema,
    deviceLogSourceSchema,
    type DeviceLogLine,
    type DeviceLogQuery,
    type DeviceLogSource
} from '@deveye/types';

import { readDocument, type StreamDeps, type StreamOrder } from './streams';

/**
 * Les journaux d'une machine, lus par un canal chiffré vers son agent : la
 * liste des sources, et une requête. Chaque demande ouvre son canal ; la
 * source, le filtre, la fenêtre et les lignes passent scellés, et le serveur
 * n'en voit rien.
 */

/** Les commandes qui ouvrent un canal de journal, et l'ordre que chacune fait signer. */
const ORDERS = {
    'agent.logSources': AGENT_LOG_SOURCES,
    'agent.logQuery': AGENT_LOG_QUERY
} as const;
export type LogCommand = keyof typeof ORDERS;

/** Ce dont ces demandes ont besoin, en plus d'un flux : envoyer la commande d'ouverture. */
export interface LogStreamDeps extends StreamDeps {
    send(
        command: LogCommand,
        input: { deviceId: string; channelId: string; opening: string }
    ): Promise<{ answer: string }>;
}

export interface LogReadOptions {
    /** L'interrompre ferme le canal : la machine arrête sa lecture. */
    signal?: AbortSignal;
}

export function logStreams(deps: LogStreamDeps) {
    /** L'ordre d'une demande : rien n'y part en clair, tout est dans `payload`, scellé. */
    const order = (command: LogCommand, deviceId: string, payload?: Uint8Array): StreamOrder => ({
        deviceId,
        kind: ORDERS[command],
        clear: [],
        payload,
        open: ({ channelId, opening }) => deps.send(command, { deviceId, channelId, opening })
    });

    return {
        /** Les journaux que la machine sait lire. */
        sources: (deviceId: string, options: LogReadOptions = {}): Promise<DeviceLogSource[]> =>
            readDocument(
                deps,
                order('agent.logSources', deviceId),
                (v) => deviceLogSourceSchema.array().safeParse(v),
                options.signal
            ),

        /** Une page de lignes d'une source, dans l'ordre du journal. */
        async query(deviceId: string, query: DeviceLogQuery, options: LogReadOptions = {}): Promise<DeviceLogLine[]> {
            const checked = deviceLogQuerySchema.safeParse(query);
            if (!checked.success) throw deps.deviceError('Recherche trop longue ou demande invalide.');
            return readDocument(
                deps,
                order('agent.logQuery', deviceId, new TextEncoder().encode(JSON.stringify(checked.data))),
                (v) => deviceLogLineSchema.array().safeParse(v),
                options.signal
            );
        }
    };
}

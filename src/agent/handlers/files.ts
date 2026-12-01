import {
    AGENT_FILES_ARCHIVE_CHUNK,
    AGENT_FILES_ARCHIVE_END,
    AGENT_FILES_ARCHIVE_PROGRESS,
    AGENT_FILES_OP_RESULT
} from '@deveye/types';

import { ack, type AgentSession, type PayloadOf } from './session';

/**
 * What an agent still answers in clear about files: the outcome of a mutation
 * or of an upload the server itself sent (`files.opResult`), and the pieces of
 * a folder archive. What a browser reads or writes travels on its channel.
 */

export async function handleFilesOpResult(
    s: AgentSession,
    payload: PayloadOf<typeof AGENT_FILES_OP_RESULT>
): Promise<void> {
    s.hub.publishFilesOp({
        deviceId: s.device.id,
        opId: payload.opId,
        op: payload.op,
        ok: payload.ok,
        error: payload.error
    });
    ack(s, 1);
}

/** `files.chunk` — one chunk of a downloaded file (last carries `done`). */
/**
 * Les trames d'une archive de dossier vont au consommateur qui l'a demandée,
 * jamais aux navigateurs. Synchrones jusqu'au hub : l'ordre d'arrivée des
 * pièces est celui de leur traitement, et `seq` le vérifie.
 */
export function handleFilesArchiveChunk(s: AgentSession, payload: PayloadOf<typeof AGENT_FILES_ARCHIVE_CHUNK>): void {
    s.hub.receiveArchiveChunk(s.device.id, s.socket, payload);
    ack(s, 1);
}

export function handleFilesArchiveProgress(
    s: AgentSession,
    payload: PayloadOf<typeof AGENT_FILES_ARCHIVE_PROGRESS>
): void {
    s.hub.receiveArchiveProgress(s.device.id, s.socket, payload);
}

export function handleFilesArchiveEnd(s: AgentSession, payload: PayloadOf<typeof AGENT_FILES_ARCHIVE_END>): void {
    s.hub.receiveArchiveEnd(s.device.id, s.socket, payload);
    ack(s, 1);
}

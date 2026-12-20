import { ws, WsError } from '@/api/ws';
import { sweepDownloads } from './downloadSink';
import { fileStreams } from './fileStreams';
import { openAgentChannel } from './open';

export type { TransferOptions } from './fileStreams';

/**
 * Les fichiers d'une machine par un canal chiffré vers son agent, sur la
 * socket de l'instance active. Un échec que la machine explique (droits,
 * chemin absent) est un `conflict` : il tient à elle, pas à l'instance.
 */
export const deviceFiles = fileStreams({
    openChannel: openAgentChannel,
    send: (command, input) => ws.send(command, input),
    deviceError: (message) => new WsError('conflict', message)
});

// Ce qu'un onglet fermé a laissé d'un téléchargement part à la visite suivante.
void sweepDownloads();

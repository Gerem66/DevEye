import { ws, WsError } from '@/api/ws';
import { logStreams } from './logStreams';
import { openAgentChannel } from './open';

export type { LogReadOptions } from './logStreams';

/**
 * Les journaux d'une machine par un canal chiffré vers son agent, sur la
 * socket de l'instance active. Un échec que la machine explique (source
 * absente, journal trop volumineux) est un `conflict` : il tient à elle, pas
 * à l'instance.
 */
export const deviceLogs = logStreams({
    openChannel: openAgentChannel,
    send: (command, input) => ws.send(command, input),
    deviceError: (message) => new WsError('conflict', message)
});

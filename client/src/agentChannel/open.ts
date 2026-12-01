import { deviceKeyFromBase64 } from '@deveye/types/crypto';

import { ws, WsError } from '@/api/ws';
import { cryptoProvider } from '@/crypto/provider';
import { randomUuid } from '@/randomUuid';
import { getActiveInstanceId } from '@/stores/workspace';
import { trustedDeviceKey } from './deviceKey';
import {
    ChannelFailure,
    openChannelOver,
    type AgentChannel,
    type AgentChannelRequest,
    type ChannelLink
} from './transport';

export type { AgentChannel, AgentChannelRequest } from './transport';

/**
 * Ouvre un canal chiffré vers l'agent d'une machine, sur la socket de
 * l'instance active. La clé visée est celle que ce navigateur a retenue pour
 * la machine : une clé changée que personne n'a comparée refuse l'ouverture
 * (`conflict`), comme une machine dont la réponse ne vient pas de cette clé.
 */
export async function openAgentChannel(request: AgentChannelRequest): Promise<AgentChannel> {
    // La socket de maintenant : changer d'instance ensuite ne déplace pas le canal.
    const connection = ws.connectionFor(getActiveInstanceId());
    if (!connection) throw new WsError('closed', 'Instance distante déconnectée');
    const key = await trustedDeviceKey(request.deviceId);
    const bytes = key === null ? null : deviceKeyFromBase64(key);
    if (bytes === null) {
        throw new WsError('conflict', 'Cette machine n’a pas annoncé sa clé : son agent est à mettre à jour.');
    }
    const link: ChannelLink = {
        post: (command, payload) => connection.postOrdered(command, payload),
        onMessage: (fn) => connection.onMessage(fn),
        onDown: (fn) =>
            connection.onStateChange((state) => {
                if (state !== 'open') fn();
            })
    };
    try {
        return await openChannelOver(link, await cryptoProvider(), bytes, randomUuid(), request);
    } catch (e) {
        if (e instanceof ChannelFailure) throw new WsError('conflict', e.message);
        throw e;
    }
}

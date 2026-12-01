import { CHAN_ACCEPT, CHAN_CLOSED, CHAN_CREDIT, CHAN_DATA } from '@deveye/types';

import type { AgentSession, PayloadOf } from './session';

// Synchrones et sans accusé de réception : l'ordre des trames d'un canal est
// celui de leur arrivée, et ses crédits tiennent lieu d'accusé.

export function handleChanAccept(s: AgentSession, payload: PayloadOf<typeof CHAN_ACCEPT>): void {
    s.hub.channels.accepted(s.device.id, s.socket, payload);
}

export function handleChanData(s: AgentSession, payload: PayloadOf<typeof CHAN_DATA>): void {
    s.hub.channels.agentData(s.device.id, s.socket, payload);
}

export function handleChanCredit(s: AgentSession, payload: PayloadOf<typeof CHAN_CREDIT>): void {
    s.hub.channels.agentCredit(s.device.id, s.socket, payload);
}

export function handleChanClosed(s: AgentSession, payload: PayloadOf<typeof CHAN_CLOSED>): void {
    s.hub.channels.closed(s.device.id, s.socket, payload);
}

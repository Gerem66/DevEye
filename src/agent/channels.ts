import type { WebSocket } from '@fastify/websocket';
import {
    CHAN_CLOSE,
    CHAN_CLOSED,
    CHAN_CREDIT,
    CHAN_DATA,
    CHANNEL_MAX_PER_CONNECTION,
    CHANNEL_WINDOW,
    type AgentChanAcceptPayload,
    type AgentChanClosedPayload,
    type AgentChanCreditPayload,
    type AgentChanDataPayload,
    type ChanClose,
    type ChanClosed,
    type ChanCredit,
    type ChanData
} from '@deveye/types';

import type { DeviceAudience } from './audience';
import { agentFrame } from './orders';

/**
 * Un agent qui connaît l'ordre répond dans la seconde ; au-delà, il ne le
 * connaît pas. Sous le délai d'une commande côté navigateur, pour que ce soit
 * cette raison-ci qui lui revienne.
 */
const OPEN_TIMEOUT_MS = 10_000;

const LOST_ACCESS = 'Vous n’avez plus accès à cette fonction sur cette machine.';

/** Un refus à rendre tel quel à qui ouvrait le canal. */
export class ChannelRefused extends Error {}

/** Ce qui ne passe que si la socket tient encore `audience` sur l'appareil ; `fail` sinon. */
export interface Gated {
    deviceId: string;
    audience: DeviceAudience;
    pass: () => void;
    fail: () => void;
}

/**
 * Le droit d'une socket dans un espace, revérifié à chaque trame sans rien
 * attendre tant que son instantané est frais. Périmé, ce qui arrive attend le
 * recalcul dans l'ordre d'arrivée : un canal ne survit pas à une trame perdue
 * ou intervertie.
 */
export type ChannelGate = (socket: WebSocket, workspaceId: number, check: Gated) => void;

export interface ChannelRequest {
    deviceId: string;
    /** L'espace sous lequel l'ouverture a été autorisée. */
    workspaceId: number;
    /** La permission que le canal exige, tant qu'il vit. */
    audience: DeviceAudience;
    /** L'ordre signé qui ouvre le canal, et ses champs. */
    command: string;
    payload: { channelId: string; opening: string } & Record<string, unknown>;
}

interface Channel {
    deviceId: string;
    channelId: string;
    browser: WebSocket;
    /** La session de l'agent qui le porte : une autre session du même appareil ne le prolonge pas. */
    agent: WebSocket;
    workspaceId: number;
    audience: DeviceAudience;
    /** Tant que `chan.accept` n'est pas arrivé. */
    opening: { resolve: (answer: string) => void; reject: (e: Error) => void; timer: NodeJS.Timeout } | null;
    /** Trames que chaque bout peut encore envoyer. */
    toDevice: number;
    toBrowser: number;
    /** Plus rien ne part vers le navigateur : il a fermé, ou sa fin lui a été dite. */
    told: boolean;
}

const keyOf = (deviceId: string, channelId: string): string => `${deviceId}\n${channelId}`;
const frameOf = (command: string, data: unknown): string => JSON.stringify({ command, payload: { ok: true, data } });

/**
 * Les canaux chiffrés entre un navigateur et l'agent d'une machine. Le hub les
 * relaie sans les lire : il sait qui a ouvert quoi, revérifie le droit de
 * l'ouvreur à chaque trame, et compte les crédits que chaque bout accorde à
 * l'autre, si bien qu'aucun des deux ne lui fait garder plus qu'une fenêtre de
 * trames. Un canal n'appartient qu'à la socket qui l'a ouvert, et meurt avec
 * elle comme avec la session de l'agent.
 */
export class AgentChannels {
    private readonly channels = new Map<string, Channel>();
    private readonly byBrowser = new Map<WebSocket, Map<string, Channel>>();

    constructor(
        private readonly agentOf: (deviceId: string) => WebSocket | undefined,
        private readonly gate: ChannelGate
    ) {}

    /**
     * Envoie l'ordre d'ouverture et rend la réponse de l'agent. Lève
     * {@link ChannelRefused} sans rien envoyer quand le canal ne peut pas
     * partir d'ici (machine hors ligne, identifiant pris, trop de canaux) ; la
     * promesse rejette de même sur le refus de l'agent, avec sa raison, ou sur
     * son silence.
     */
    open(browser: WebSocket, request: ChannelRequest): Promise<string> {
        const { deviceId } = request;
        const { channelId } = request.payload;
        const agent = this.agentOf(deviceId);
        if (!agent) throw new ChannelRefused('La machine n’est pas connectée.');
        const mine = this.byBrowser.get(browser) ?? new Map<string, Channel>();
        if (mine.has(channelId) || this.channels.has(keyOf(deviceId, channelId))) {
            throw new ChannelRefused('Cette session est déjà ouverte.');
        }
        if (mine.size >= CHANNEL_MAX_PER_CONNECTION) {
            throw new ChannelRefused('Trop de sessions ouvertes à la fois depuis cette page.');
        }
        const channel: Channel = {
            deviceId,
            channelId,
            browser,
            agent,
            workspaceId: request.workspaceId,
            audience: request.audience,
            opening: null,
            toDevice: CHANNEL_WINDOW,
            toBrowser: CHANNEL_WINDOW,
            told: false
        };
        return new Promise<string>((resolve, reject) => {
            const timer = setTimeout(
                () =>
                    this.end(
                        channel,
                        'La machine ne répond pas à l’ouverture de la session : son agent est peut-être à mettre à jour.'
                    ),
                OPEN_TIMEOUT_MS
            );
            timer.unref();
            channel.opening = { resolve, reject, timer };
            // Inscrit avant l'ordre : une réponse immédiate ne doit pas se perdre.
            this.channels.set(keyOf(deviceId, channelId), channel);
            mine.set(channelId, channel);
            this.byBrowser.set(browser, mine);
            this.toAgent(channel, request.command, request.payload);
        });
    }

    /** Une trame scellée du navigateur, vers la machine. */
    data(browser: WebSocket, frame: ChanData): void {
        const channel = this.byBrowser.get(browser)?.get(frame.channelId);
        if (!channel) return;
        if (channel.opening) return this.end(channel, 'Trame envoyée avant l’ouverture de la session.');
        if (channel.toDevice <= 0) {
            return this.end(channel, 'Le navigateur a envoyé plus que ce qui lui était permis.');
        }
        channel.toDevice -= 1;
        this.gate(browser, channel.workspaceId, {
            deviceId: channel.deviceId,
            audience: channel.audience,
            pass: () => {
                if (this.live(channel)) this.toAgent(channel, CHAN_DATA, frame);
            },
            fail: () => this.end(channel, LOST_ACCESS)
        });
    }

    /** Le navigateur a consommé des trames : la machine peut en envoyer autant. */
    credit(browser: WebSocket, grant: ChanCredit): void {
        const channel = this.byBrowser.get(browser)?.get(grant.channelId);
        if (!channel || channel.opening) return;
        // Qui rend plus qu'il n'a reçu ferait garder au serveur plus qu'une fenêtre.
        if (channel.toBrowser + grant.credits > CHANNEL_WINDOW) {
            return this.end(channel, 'Le navigateur a accordé plus de crédits qu’il n’a reçu de trames.');
        }
        channel.toBrowser += grant.credits;
        this.toAgent(channel, CHAN_CREDIT, grant);
    }

    /** Le navigateur en a fini : la machine arrête ce qu'elle faisait pour lui. */
    close(browser: WebSocket, closing: ChanClose): void {
        const channel = this.byBrowser.get(browser)?.get(closing.channelId);
        if (!channel) return;
        channel.told = true;
        this.end(channel, null);
    }

    /** La socket du navigateur s'est fermée : rien de ce qu'elle a ouvert ne reste sur une machine. */
    dropBrowser(browser: WebSocket): void {
        for (const channel of [...(this.byBrowser.get(browser)?.values() ?? [])]) {
            channel.told = true;
            this.end(channel, null);
        }
    }

    /** Les appareils sur lesquels cette socket tient un canal au titre de cet espace. */
    devicesOf(browser: WebSocket, workspaceId: number): string[] {
        const held = new Set<string>();
        for (const channel of this.byBrowser.get(browser)?.values() ?? []) {
            if (channel.workspaceId === workspaceId) held.add(channel.deviceId);
        }
        return [...held];
    }

    /** Ces appareils ne sont plus visibles de l'espace : leurs canaux ouverts à ce titre se ferment. */
    dropDevices(browser: WebSocket, workspaceId: number, deviceIds: readonly string[]): void {
        for (const channel of [...(this.byBrowser.get(browser)?.values() ?? [])]) {
            if (channel.workspaceId === workspaceId && deviceIds.includes(channel.deviceId)) {
                this.end(channel, LOST_ACCESS);
            }
        }
    }

    accepted(deviceId: string, agent: WebSocket, payload: AgentChanAcceptPayload): void {
        const channel = this.of(deviceId, agent, payload.channelId);
        if (!channel?.opening) return;
        clearTimeout(channel.opening.timer);
        channel.opening.resolve(payload.answer);
        channel.opening = null;
    }

    /** Une trame scellée de la machine, vers le navigateur qui a ouvert le canal. */
    agentData(deviceId: string, agent: WebSocket, payload: AgentChanDataPayload): void {
        const channel = this.of(deviceId, agent, payload.channelId);
        if (!channel) return;
        if (channel.opening) return this.end(channel, 'L’agent a envoyé une trame avant d’accepter la session.');
        if (channel.toBrowser <= 0) return this.end(channel, 'L’agent a envoyé plus que ce qui lui était permis.');
        channel.toBrowser -= 1;
        const frame: ChanData = {
            channelId: payload.channelId,
            seq: payload.seq,
            last: payload.last,
            sealed: payload.sealed
        };
        this.toBrowser(channel, CHAN_DATA, frame);
    }

    /** La machine a consommé des trames : le navigateur peut en envoyer autant. */
    agentCredit(deviceId: string, agent: WebSocket, payload: AgentChanCreditPayload): void {
        const channel = this.of(deviceId, agent, payload.channelId);
        if (!channel || channel.opening) return;
        if (channel.toDevice + payload.credits > CHANNEL_WINDOW) {
            return this.end(channel, 'L’agent a accordé plus de crédits qu’il n’a reçu de trames.');
        }
        channel.toDevice += payload.credits;
        const grant: ChanCredit = { channelId: payload.channelId, credits: payload.credits };
        this.toBrowser(channel, CHAN_CREDIT, grant);
    }

    /** La machine a fermé le canal : refus de l'ouvrir, ou fin de ce qu'il portait. */
    closed(deviceId: string, agent: WebSocket, payload: AgentChanClosedPayload): void {
        const channel = this.of(deviceId, agent, payload.channelId);
        if (!channel) return;
        this.forget(channel);
        if (channel.opening) {
            clearTimeout(channel.opening.timer);
            channel.opening.reject(new ChannelRefused(payload.error ?? 'La machine a refusé d’ouvrir la session.'));
            channel.opening = null;
            return;
        }
        // Par la même file que les trames : la fin ne double pas ce qui la précède.
        const closed: ChanClosed = { channelId: channel.channelId, error: payload.error };
        this.gate(channel.browser, channel.workspaceId, {
            deviceId: channel.deviceId,
            audience: channel.audience,
            pass: () => this.tell(channel, closed),
            fail: () => this.tell(channel, { channelId: channel.channelId, error: LOST_ACCESS })
        });
    }

    /** La session de l'agent est tombée : chacun de ses canaux se ferme chez qui l'a ouvert. */
    failAgent(agent: WebSocket, reason: string): void {
        for (const channel of [...this.channels.values()]) {
            if (channel.agent === agent) this.end(channel, reason);
        }
    }

    private of(deviceId: string, agent: WebSocket, channelId: string): Channel | null {
        const channel = this.channels.get(keyOf(deviceId, channelId));
        return channel && channel.agent === agent ? channel : null;
    }

    private live(channel: Channel): boolean {
        return this.channels.get(keyOf(channel.deviceId, channel.channelId)) === channel;
    }

    private forget(channel: Channel): void {
        this.channels.delete(keyOf(channel.deviceId, channel.channelId));
        const mine = this.byBrowser.get(channel.browser);
        mine?.delete(channel.channelId);
        if (mine?.size === 0) this.byBrowser.delete(channel.browser);
    }

    /**
     * Ferme le canal des deux côtés. Avant `chan.accept`, c'est la commande
     * d'ouverture qui échoue : `error` va à sa promesse, pas à une trame.
     */
    private end(channel: Channel, error: string | null): void {
        if (!this.live(channel)) return;
        this.forget(channel);
        this.toAgent(channel, CHAN_CLOSE, { channelId: channel.channelId } satisfies ChanClose);
        if (channel.opening) {
            clearTimeout(channel.opening.timer);
            channel.opening.reject(new ChannelRefused(error ?? 'Session fermée avant son ouverture.'));
            channel.opening = null;
            return;
        }
        this.tell(channel, { channelId: channel.channelId, error: error ?? undefined });
    }

    /** La fin du canal, dite une fois à son navigateur. */
    private tell(channel: Channel, closed: ChanClosed): void {
        if (channel.told) return;
        channel.told = true;
        this.send(channel.browser, frameOf(CHAN_CLOSED, closed));
    }

    private toBrowser(channel: Channel, command: string, data: unknown): void {
        this.gate(channel.browser, channel.workspaceId, {
            deviceId: channel.deviceId,
            audience: channel.audience,
            pass: () => {
                if (!channel.told) this.send(channel.browser, frameOf(command, data));
            },
            fail: () => this.end(channel, LOST_ACCESS)
        });
    }

    /** Une trame vers la session du canal ; une session remplacée ne reçoit plus rien. */
    private toAgent(channel: Channel, command: string, payload: unknown): void {
        if (this.agentOf(channel.deviceId) !== channel.agent) return;
        this.send(channel.agent, agentFrame(channel.deviceId, command, payload));
    }

    private send(socket: WebSocket, frame: string): void {
        try {
            socket.send(frame);
        } catch {
            /* la socket se ferme : sa fermeture solde le canal */
        }
    }
}

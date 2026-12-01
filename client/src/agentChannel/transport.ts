import {
    CHAN_CLOSE,
    CHAN_CLOSED,
    CHAN_CREDIT,
    CHAN_DATA,
    CHANNEL_CREDIT_BATCH,
    CHANNEL_WINDOW,
    chanClosedSchema,
    chanCreditSchema,
    chanDataSchema,
    type ChanData,
    type ServerMessage
} from '@deveye/types';
import {
    channelClear,
    channelPrologue,
    fromBase64,
    openChannel,
    toBase64,
    type Channel,
    type CryptoProvider
} from '@deveye/types/crypto';

/**
 * Un canal chiffré vers l'agent d'une machine, vu du navigateur : la poignée de
 * main, puis des messages scellés dans les deux sens, que le serveur relaie
 * sans pouvoir les lire. Chaque bout n'envoie que ce que l'autre lui a accordé
 * (crédits) : une machine qui écrit plus vite que la page ne lit est freinée
 * chez elle.
 */

/** La socket qui porte le canal, réduite à ce qu'il lui demande. */
export interface ChannelLink {
    /** Poste une trame sans réponse, sans la laisser tomber ; `false` quand la socket n'est pas ouverte. */
    post(command: string, payload: unknown): boolean;
    onMessage(fn: (msg: ServerMessage) => void): () => void;
    /** Appelle `fn` quand la socket n'est plus ouverte. */
    onDown(fn: () => void): () => void;
}

export interface AgentChannelRequest {
    deviceId: string;
    /** L'ordre que la commande d'ouverture fait signer pour la machine, `term.open`. */
    kind: string;
    /**
     * Ce que la demande dit à la machine sans que le serveur le lise (le
     * filtre d'une recherche) : scellé dans le message d'ouverture.
     */
    payload?: Uint8Array;
    /**
     * Les champs de la demande qui voyagent en clair, dans l'ordre que leur
     * genre fixe : la poignée de main y est liée, et échoue si le serveur en
     * transmet d'autres à la machine.
     */
    clear: readonly string[];
    /** Envoie la commande d'ouverture, et rend la réponse de la machine. */
    open(opening: { channelId: string; opening: string }): Promise<{ answer: string }>;
    /**
     * Un message de la machine, dans l'ordre où elle les a scellés ; `last` : elle
     * n'en enverra plus. Le crédit de la trame lui est rendu quand la promesse
     * aboutit : c'est ce qui la freine.
     */
    onMessage(plain: Uint8Array, last: boolean): void | Promise<void>;
    /**
     * Le canal s'est fermé sans que `close()` l'ait demandé. `error` est nul
     * quand la machine avait envoyé son dernier message.
     */
    onClose(error: string | null): void;
}

export interface AgentChannel {
    /**
     * Scelle et envoie un message ; attend un crédit s'il n'en reste pas.
     * `last` : c'est le dernier de ce bout, plus rien ne part ensuite. Rejette
     * une fois le canal fermé.
     */
    send(plain: Uint8Array, last?: boolean): Promise<void>;
    /** Ferme le canal : la machine arrête ce qu'elle faisait pour lui. */
    close(): void;
}

/** Un échec à dire tel quel à la personne. */
export class ChannelFailure extends Error {}

const LINK_DOWN = 'La connexion au serveur a été perdue.';
const CUT_SHORT = 'La session a été coupée avant sa fin.';
const TAMPERED = 'Une trame de la session a été perdue ou modifiée en route : la session est fermée.';
const NOT_THE_DEVICE =
    'La machine n’a pas prouvé qu’elle tient la clé que ce navigateur lui connaît : rien n’a été ouvert. Comparez la clé de la machine, puis réessayez.';

/**
 * Ouvre un canal vers la machine qui tient `deviceKey`. Rejette si la commande
 * d'ouverture échoue, ou en {@link ChannelFailure} si la réponse ne vient pas
 * de cette clé.
 */
export async function openChannelOver(
    link: ChannelLink,
    provider: CryptoProvider,
    deviceKey: Uint8Array,
    channelId: string,
    request: AgentChannelRequest
): Promise<AgentChannel> {
    const opening = await openChannel(provider, {
        deviceKey,
        payload: request.payload,
        prologue: channelPrologue({
            deviceId: request.deviceId,
            channelId,
            kind: request.kind,
            clear: channelClear(request.clear)
        })
    });

    let channel: Channel | null = null;
    let over = false;
    /** La machine a envoyé son dernier message. */
    let ended = false;
    /** Trames que ce bout peut encore envoyer, et trames lues dont le crédit n'est pas rendu. */
    let credits = CHANNEL_WINDOW;
    let owed = 0;
    const waiting: (() => void)[] = [];
    // Ce qui arrive avant la fin de la poignée de main attend qu'elle soit lue.
    let ready = (): void => undefined;
    let inbound = new Promise<void>((resolve) => {
        ready = resolve;
    });
    let outbound = Promise.resolve();

    const teardown = (): boolean => {
        if (over) return false;
        over = true;
        offMessage();
        offDown();
        for (const wake of waiting.splice(0)) wake();
        return true;
    };
    /** Fermé d'ailleurs, ou par une trame qui ne s'ouvre pas : `onClose` le dit, sauf avant l'ouverture. */
    const closed = (error: string | null, tellDevice: boolean): void => {
        if (!teardown()) return;
        if (tellDevice) link.post(CHAN_CLOSE, { channelId });
        if (channel) request.onClose(error);
    };

    const receive = async (frame: ChanData): Promise<void> => {
        if (over || !channel) return;
        let plain: Uint8Array;
        try {
            const sealed = fromBase64(frame.sealed);
            if (sealed === null) throw new Error('base64');
            plain = await channel.open({ seq: frame.seq, last: frame.last, sealed });
        } catch {
            closed(TAMPERED, true);
            return;
        }
        if (over) return;
        ended = frame.last;
        await request.onMessage(plain, frame.last);
        owed += 1;
        if (over || ended || owed < CHANNEL_CREDIT_BATCH) return;
        link.post(CHAN_CREDIT, { channelId, credits: owed });
        owed = 0;
    };

    const mine = (data: unknown): boolean => (data as { channelId?: unknown } | null)?.channelId === channelId;
    const offMessage = link.onMessage((msg) => {
        if (!msg.payload.ok || !mine(msg.payload.data)) return;
        if (msg.command === CHAN_CREDIT) {
            const grant = chanCreditSchema.safeParse(msg.payload.data);
            if (!grant.success) return;
            credits += grant.data.credits;
            for (const wake of waiting.splice(0)) wake();
        } else if (msg.command === CHAN_DATA) {
            const frame = chanDataSchema.safeParse(msg.payload.data);
            // Une trame illisible manquera à la suivante, qui fermera le canal.
            if (frame.success) inbound = inbound.then(() => receive(frame.data)).catch(() => closed(TAMPERED, true));
        } else if (msg.command === CHAN_CLOSED) {
            const end = chanClosedSchema.safeParse(msg.payload.data);
            // Derrière les trames déjà reçues : la fin ne les double pas.
            if (end.success) inbound = inbound.then(() => closed(end.data.error ?? (ended ? null : CUT_SHORT), false));
        }
    });
    const offDown = link.onDown(() => closed(LINK_DOWN, false));

    try {
        const { answer } = await request.open({ channelId, opening: toBase64(opening.message) });
        if (over) throw new ChannelFailure(LINK_DOWN);
        const bytes = fromBase64(answer);
        try {
            if (bytes === null) throw new Error('base64');
            channel = (await opening.finish(bytes)).channel;
        } catch {
            link.post(CHAN_CLOSE, { channelId });
            throw new ChannelFailure(NOT_THE_DEVICE);
        }
        if (over) throw new ChannelFailure(LINK_DOWN);
    } catch (e) {
        teardown();
        ready();
        throw e;
    }
    ready();

    const open = channel;
    return {
        send(plain, last = false) {
            const sent = outbound.then(async () => {
                while (credits === 0 && !over) await new Promise<void>((wake) => waiting.push(wake));
                if (over) throw new ChannelFailure('La session est fermée.');
                credits -= 1;
                const frame = await open.seal(plain, last);
                const posted = link.post(CHAN_DATA, {
                    channelId,
                    seq: frame.seq,
                    last: frame.last,
                    sealed: toBase64(frame.sealed)
                });
                if (posted) return;
                closed(LINK_DOWN, false);
                throw new ChannelFailure(LINK_DOWN);
            });
            outbound = sent.catch(() => undefined);
            return sent;
        },
        close() {
            if (teardown()) link.post(CHAN_CLOSE, { channelId });
        }
    };
}

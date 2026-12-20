import { streamMessage } from '@deveye/types';

import type { AgentChannel, AgentChannelRequest } from './transport';

/**
 * Un flux sur un canal chiffré vers l'agent d'une machine : l'ordre ouvre son
 * canal, puis la machine y envoie les pièces de sa réponse et sa fin. Les
 * fichiers et les journaux d'une machine passent par là.
 */

/** Ce dont un flux a besoin : ouvrir un canal, et dire un échec. */
export interface StreamDeps {
    openChannel(request: AgentChannelRequest): Promise<AgentChannel>;
    /** L'erreur à lever pour ce que la machine dit avoir raté chez elle (droits, chemin, source absente). */
    deviceError(message: string): Error;
}

/** L'ordre qui ouvre le canal d'un flux. */
export type StreamOrder = Pick<AgentChannelRequest, 'deviceId' | 'kind' | 'clear' | 'payload' | 'open'>;

const CUT = 'La session a été coupée avant sa fin.';
const GARBLED = 'Réponse de la machine illisible.';

/**
 * Ouvre le canal d'un ordre et suit ce que la machine y envoie jusqu'à sa
 * fin. `feed`, quand il y en a un, envoie d'abord ce que le navigateur a à
 * dire (les pièces d'un fichier). Rejette sur la fin en erreur de la machine,
 * sur un canal coupé, et sur `signal`, qui ferme le canal.
 */
export function exchangeStream(
    deps: StreamDeps,
    order: StreamOrder,
    options: {
        /** Une promesse retient la pièce suivante jusqu'à ce qu'elle se résolve ; rejetée, elle fait échouer le flux. */
        onPiece(bytes: Uint8Array): void | Promise<void>;
        feed?(channel: AgentChannel): Promise<void>;
        signal?: AbortSignal;
    }
): Promise<void> {
    return new Promise<void>((resolve, reject) => {
        let settled = false;
        let channel: AgentChannel | null = null;
        const settle = (error: Error | null): void => {
            if (settled) return;
            settled = true;
            options.signal?.removeEventListener('abort', onAbort);
            channel?.close();
            if (error) reject(error);
            else resolve();
        };
        const failed = (e: unknown): void => settle(e instanceof Error ? e : new Error(String(e)));
        const onAbort = (): void => settle(deps.deviceError('Demande interrompue.'));
        if (options.signal?.aborted) return onAbort();
        options.signal?.addEventListener('abort', onAbort, { once: true });

        deps.openChannel({
            ...order,
            onMessage(plain) {
                const message = streamMessage.read(plain);
                if (message === null) return settle(deps.deviceError(GARBLED));
                if (message.kind === 'piece') return Promise.resolve(options.onPiece(message.bytes)).catch(failed);
                settle(message.end.error ? deps.deviceError(message.end.error) : null);
            },
            onClose: (error) => settle(deps.deviceError(error ?? CUT))
        }).then((opened) => {
            if (settled) return opened.close();
            channel = opened;
            options.feed?.(opened).catch(failed);
        }, failed);
    });
}

/** Le corps entier d'une réponse en JSON, relu par son schéma. */
export async function readDocument<T>(
    deps: StreamDeps,
    order: StreamOrder,
    parse: (value: unknown) => { success: true; data: T } | { success: false },
    signal?: AbortSignal
): Promise<T> {
    const pieces: Uint8Array[] = [];
    await exchangeStream(deps, order, { signal, onPiece: (bytes) => void pieces.push(bytes) });
    let value: unknown;
    try {
        value = JSON.parse(await new Blob(pieces as BlobPart[]).text());
    } catch {
        throw deps.deviceError(GARBLED);
    }
    const parsed = parse(value);
    if (!parsed.success) throw deps.deviceError(GARBLED);
    return parsed.data;
}

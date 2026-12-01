import {
    AGENT_FILES_ANALYZE,
    AGENT_FILES_DOWNLOAD,
    AGENT_FILES_LIST,
    AGENT_FILES_PUT,
    AGENT_FILES_SEARCH,
    fileClearFields,
    fileListingSchema,
    fileSearchResultSchema,
    fileUsageEntrySchema,
    STREAM_PIECE_BYTES,
    streamMessage,
    type FileListing,
    type FileSearchFilter,
    type FileSearchResult,
    type FileUsageEntry
} from '@deveye/types';

import type { AgentChannel, AgentChannelRequest } from './transport';

/**
 * Les fichiers d'une machine, lus et écrits par un canal chiffré vers son
 * agent : une liste, une analyse, une recherche, un téléchargement, un envoi.
 * Chaque geste ouvre son canal ; ce que la machine lit ou reçoit passe scellé,
 * et le serveur ne voit que le chemin.
 */

/** Les commandes qui ouvrent un canal de fichier, et l'ordre que chacune fait signer. */
const ORDERS = {
    'agent.filesList': AGENT_FILES_LIST,
    'agent.filesAnalyze': AGENT_FILES_ANALYZE,
    'agent.filesSearch': AGENT_FILES_SEARCH,
    'agent.filesDownload': AGENT_FILES_DOWNLOAD,
    'agent.filesPut': AGENT_FILES_PUT
} as const;
export type FileCommand = keyof typeof ORDERS;

/** Ce dont ces gestes ont besoin : ouvrir un canal, envoyer la commande d'ouverture, dire un échec. */
export interface FileStreamDeps {
    openChannel(request: AgentChannelRequest): Promise<AgentChannel>;
    send(
        command: FileCommand,
        input: { deviceId: string; channelId: string; path: string; opening: string }
    ): Promise<{ answer: string }>;
    /** L'erreur à lever pour ce que la machine dit avoir raté chez elle (droits, chemin). */
    deviceError(message: string): Error;
}

export interface TransferOptions {
    /** Octets passés jusqu'ici, et le total quand il est connu (un envoi). */
    onProgress?(done: number, total: number | null): void;
    /** L'interrompre ferme le canal : la machine arrête, et rien n'est mis en place. */
    signal?: AbortSignal;
}

const CUT = 'La session a été coupée avant sa fin.';

export function fileStreams(deps: FileStreamDeps) {
    /**
     * Ouvre le canal d'un ordre et suit ce que la machine y envoie jusqu'à sa
     * fin. `feed`, quand il y en a un, envoie d'abord ce que le navigateur a à
     * dire (les pièces d'un fichier). Rejette sur la fin en erreur de la
     * machine, sur un canal coupé, et sur `signal`.
     */
    function exchange(
        command: FileCommand,
        deviceId: string,
        path: string,
        options: {
            payload?: Uint8Array;
            onPiece(bytes: Uint8Array): void;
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
            const onAbort = (): void => settle(deps.deviceError('Transfert interrompu.'));
            if (options.signal?.aborted) return onAbort();
            options.signal?.addEventListener('abort', onAbort, { once: true });

            deps.openChannel({
                deviceId,
                kind: ORDERS[command],
                clear: fileClearFields({ path }),
                payload: options.payload,
                open: ({ channelId, opening }) => deps.send(command, { deviceId, channelId, path, opening }),
                onMessage(plain) {
                    const message = streamMessage.read(plain);
                    if (message === null) return settle(deps.deviceError('Réponse de la machine illisible.'));
                    if (message.kind === 'piece') return options.onPiece(message.bytes);
                    settle(message.end.error ? deps.deviceError(message.end.error) : null);
                },
                onClose: (error) => settle(deps.deviceError(error ?? CUT))
            }).then(
                (opened) => {
                    if (settled) return opened.close();
                    channel = opened;
                    options.feed?.(opened).catch((e: unknown) => settle(e instanceof Error ? e : new Error(String(e))));
                },
                (e: unknown) => settle(e instanceof Error ? e : new Error(String(e)))
            );
        });
    }

    /** Le corps entier d'une réponse en JSON, relu par son schéma. */
    async function document<T>(
        command: FileCommand,
        deviceId: string,
        path: string,
        parse: (value: unknown) => { success: true; data: T } | { success: false },
        payload?: Uint8Array
    ): Promise<T> {
        const pieces: Uint8Array[] = [];
        await exchange(command, deviceId, path, { payload, onPiece: (bytes) => void pieces.push(bytes) });
        let value: unknown;
        try {
            value = JSON.parse(await new Blob(pieces as BlobPart[]).text());
        } catch {
            throw deps.deviceError('Réponse de la machine illisible.');
        }
        const parsed = parse(value);
        if (!parsed.success) throw deps.deviceError('Réponse de la machine illisible.');
        return parsed.data;
    }

    return {
        /** Le contenu d'un dossier de la machine. */
        list: (deviceId: string, path: string): Promise<FileListing> =>
            document('agent.filesList', deviceId, path, (v) => fileListingSchema.safeParse(v)),

        /** Le poids de chaque enfant d'un dossier, sous-dossiers compris. */
        analyze: (deviceId: string, path: string): Promise<FileUsageEntry[]> =>
            document('agent.filesAnalyze', deviceId, path, (v) => fileUsageEntrySchema.array().safeParse(v)),

        /** Une recherche sous un dossier. Le filtre part scellé : le serveur ne voit que le dossier fouillé. */
        search: (deviceId: string, path: string, filter: FileSearchFilter): Promise<FileSearchResult> =>
            document(
                'agent.filesSearch',
                deviceId,
                path,
                (v) => fileSearchResultSchema.safeParse(v),
                new TextEncoder().encode(JSON.stringify(filter))
            ),

        /** Un fichier de la machine, ou un dossier en archive `.tar.gz` qu'elle construit à la volée. */
        async download(deviceId: string, path: string, options: TransferOptions = {}): Promise<Blob> {
            const pieces: Uint8Array[] = [];
            let done = 0;
            await exchange('agent.filesDownload', deviceId, path, {
                signal: options.signal,
                onPiece(bytes) {
                    pieces.push(bytes);
                    done += bytes.length;
                    options.onProgress?.(done, null);
                }
            });
            return new Blob(pieces as BlobPart[]);
        },

        /**
         * Écrit `file` à `path` sur la machine, lu tranche par tranche : le
         * fichier n'est jamais entier en mémoire. La machine ne le met en place
         * qu'une fois tout reçu ; un envoi coupé laisse la destination intacte.
         */
        async put(deviceId: string, path: string, file: Blob, options: TransferOptions = {}): Promise<void> {
            await exchange('agent.filesPut', deviceId, path, {
                signal: options.signal,
                // La machine ne renvoie que sa fin : son verdict.
                onPiece: () => undefined,
                async feed(channel) {
                    for (let at = 0; at < file.size; at += STREAM_PIECE_BYTES) {
                        const slice = new Uint8Array(await file.slice(at, at + STREAM_PIECE_BYTES).arrayBuffer());
                        await channel.send(streamMessage.piece(slice));
                        options.onProgress?.(Math.min(at + slice.length, file.size), file.size);
                    }
                    await channel.send(streamMessage.end(), true);
                }
            });
        }
    };
}

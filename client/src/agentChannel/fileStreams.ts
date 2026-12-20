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

import { downloadSink } from './downloadSink';
import { exchangeStream, readDocument, type StreamDeps, type StreamOrder } from './streams';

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

/** Ce dont ces gestes ont besoin, en plus d'un flux : envoyer la commande d'ouverture. */
export interface FileStreamDeps extends StreamDeps {
    send(
        command: FileCommand,
        input: { deviceId: string; channelId: string; path: string; opening: string }
    ): Promise<{ answer: string }>;
}

export interface TransferOptions {
    /** Octets passés jusqu'ici, et le total quand il est connu (un envoi). */
    onProgress?(done: number, total: number | null): void;
    /** L'interrompre ferme le canal : la machine arrête, et rien n'est mis en place. */
    signal?: AbortSignal;
}

export function fileStreams(deps: FileStreamDeps) {
    /** L'ordre d'un geste sur `path` : le chemin part en clair, lié à la poignée de main. */
    const order = (command: FileCommand, deviceId: string, path: string, payload?: Uint8Array): StreamOrder => ({
        deviceId,
        kind: ORDERS[command],
        clear: fileClearFields({ path }),
        payload,
        open: ({ channelId, opening }) => deps.send(command, { deviceId, channelId, path, opening })
    });

    return {
        /** Le contenu d'un dossier de la machine. */
        list: (deviceId: string, path: string): Promise<FileListing> =>
            readDocument(deps, order('agent.filesList', deviceId, path), (v) => fileListingSchema.safeParse(v)),

        /** Le poids de chaque enfant d'un dossier, sous-dossiers compris. */
        analyze: (deviceId: string, path: string): Promise<FileUsageEntry[]> =>
            readDocument(deps, order('agent.filesAnalyze', deviceId, path), (v) =>
                fileUsageEntrySchema.array().safeParse(v)
            ),

        /** Une recherche sous un dossier. Le filtre part scellé : le serveur ne voit que le dossier fouillé. */
        search: (deviceId: string, path: string, filter: FileSearchFilter): Promise<FileSearchResult> =>
            readDocument(
                deps,
                order('agent.filesSearch', deviceId, path, new TextEncoder().encode(JSON.stringify(filter))),
                (v) => fileSearchResultSchema.safeParse(v)
            ),

        /**
         * Un fichier de la machine, ou un dossier en archive `.tar.gz` qu'elle
         * construit à la volée. Au-delà d'un segment, ce qui arrive s'écrit sur
         * le disque du navigateur : le fichier ne tient jamais entier en mémoire.
         */
        async download(deviceId: string, path: string, options: TransferOptions = {}): Promise<Blob> {
            const sink = downloadSink();
            let done = 0;
            try {
                await exchangeStream(deps, order('agent.filesDownload', deviceId, path), {
                    signal: options.signal,
                    async onPiece(bytes) {
                        await sink.write(bytes);
                        done += bytes.length;
                        options.onProgress?.(done, null);
                    }
                });
            } catch (e) {
                sink.discard();
                throw e;
            }
            return sink.finish();
        },

        /**
         * Écrit `file` à `path` sur la machine, lu tranche par tranche : le
         * fichier n'est jamais entier en mémoire. La machine ne le met en place
         * qu'une fois tout reçu ; un envoi coupé laisse la destination intacte.
         */
        async put(deviceId: string, path: string, file: Blob, options: TransferOptions = {}): Promise<void> {
            await exchangeStream(deps, order('agent.filesPut', deviceId, path), {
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

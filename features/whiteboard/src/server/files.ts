import { createHash } from 'node:crypto';

import { ITEM_SEAL_BYTES } from '@deveye/types/crypto';
import { MODERATION_PROVIDER, type ModerationProvider } from '@deveye/types/sdk';
import { FeatureError, openSealedStream, sealStream, type SdkProviders } from '@deveye/types/sdk/server';

import {
    FILE_MAX_BYTES,
    FILES_BATCH_CHARS,
    SEALED_FILE_MAX_BYTES,
    type BoardFile,
    type SealedFile,
    type WhiteboardFileMime
} from '../contracts/domain';
import { newObjectKey, now, whiteboard } from './_shared';
import type { BoardRow, FileRow, WhiteboardRepo } from './repo';

/** Ce que lit qui envoie une image : le détail reste au journal, la variable à régler est nommée. */
export const STORAGE_REFUSAL =
    'Le stockage des images n’est pas utilisable sur ce serveur : son administrateur doit régler WHITEBOARD_STORAGE_DIR.';

const EXTENSION: Record<WhiteboardFileMime, string> = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/svg+xml': 'svg'
};

/** Le base64 d'une data URL, strict : un octet de trop ou de travers refuse tout. */
export function decodeDataUrl(dataURL: string, mime: WhiteboardFileMime): Buffer {
    const prefix = `data:${mime};base64,`;
    if (!dataURL.startsWith(prefix))
        throw new FeatureError('validation', 'Image illisible : son type ne correspond pas.');
    const b64 = dataURL.slice(prefix.length);
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64) || b64.length % 4 !== 0) {
        throw new FeatureError('validation', 'Image illisible.');
    }
    if ((b64.length / 4) * 3 > FILE_MAX_BYTES + 3) {
        throw new FeatureError('validation', 'Image trop lourde : 4 Mo au plus.');
    }
    const bytes = Buffer.from(b64, 'base64');
    if (bytes.length === 0 || bytes.length > FILE_MAX_BYTES) {
        throw new FeatureError('validation', 'Image trop lourde : 4 Mo au plus.');
    }
    return bytes;
}

/** Ce que la colonne `mime` porte pour l'image d'un tableau scellé : son type est dans ce que le navigateur a scellé. */
export const SEALED_MIME = 'sealed';

/** Les octets qu'un navigateur a scellés, strictement décodés. Le serveur n'en lit que la taille. */
export function decodeSealed(base64: string): Buffer {
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(base64) || base64.length % 4 !== 0) {
        throw new FeatureError('validation', 'Image illisible.');
    }
    const bytes = Buffer.from(base64, 'base64');
    if (bytes.length <= ITEM_SEAL_BYTES) throw new FeatureError('validation', 'Image illisible.');
    if (bytes.length > SEALED_FILE_MAX_BYTES) {
        throw new FeatureError('validation', 'Image trop lourde : 4 Mo au plus.');
    }
    return bytes;
}

/** Les premiers octets disent le format : le type annoncé par le navigateur ne suffit pas. */
export function looksLike(bytes: Buffer, mime: WhiteboardFileMime): boolean {
    const starts = (sig: number[], at = 0) => sig.every((b, i) => bytes[at + i] === b);
    switch (mime) {
        case 'image/png':
            return starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        case 'image/jpeg':
            return starts([0xff, 0xd8, 0xff]);
        case 'image/gif':
            return (
                bytes.subarray(0, 6).toString('latin1') === 'GIF87a' ||
                bytes.subarray(0, 6).toString('latin1') === 'GIF89a'
            );
        case 'image/webp':
            return (
                bytes.subarray(0, 4).toString('latin1') === 'RIFF' &&
                bytes.subarray(8, 12).toString('latin1') === 'WEBP'
            );
        case 'image/svg+xml':
            // Rendu par Excalidraw dans une balise <img> : aucun script ne s'y exécute.
            return /<svg[\s>]/i.test(bytes.subarray(0, 4096).toString('utf8'));
    }
}

async function* once(bytes: Uint8Array): AsyncGenerator<Uint8Array> {
    yield bytes;
}

async function collect(source: AsyncIterable<Buffer>): Promise<Buffer> {
    const parts: Buffer[] = [];
    for await (const part of source) parts.push(part);
    return Buffer.concat(parts);
}

/** Les octets d'une image, ouverts. Lève si l'objet manque ou ne s'authentifie pas. */
export async function readFileBytes(objectKey: string): Promise<Buffer> {
    const { objects, keys } = whiteboard();
    return collect(openSealedStream(keys.files, objects.get(objectKey)));
}

/** Une copie d'objet telle quelle, sous une nouvelle clé : le scellé ne dépend pas du chemin. */
export async function copyObject(from: string): Promise<string> {
    const { objects } = whiteboard();
    const to = newObjectKey();
    await objects.put(to, objects.get(from));
    return to;
}

type ClearImage = { mime: WhiteboardFileMime; dataURL: string; title: string };

export interface FileAddInput {
    repo: WhiteboardRepo;
    providers: SdkProviders;
    board: BoardRow;
    userId: number;
    fileId: string;
    /** `title` : le contexte que la modération reçoit. `sealed` : ce que le navigateur a scellé, en base64. */
    image: ClearImage | { sealed: string };
    /**
     * L'image en remplacera une autre du même tableau, rescellée sous une clé
     * neuve : elle n'est pas comptée une seconde fois, et reste orpheline tant
     * que la scène rescellée ne la montre pas.
     */
    staged?: boolean;
}

/** Lève quand la modération, si elle est installée, refuse l'image. */
async function moderate(input: FileAddInput, image: ClearImage, bytes: Buffer): Promise<void> {
    const moderation = input.providers.get<ModerationProvider>(MODERATION_PROVIDER);
    if (!moderation) return;
    const hit = await moderation.check({
        sha256: createHash('sha256').update(bytes).digest('hex'),
        name: `${input.fileId}.${EXTENSION[image.mime]}`,
        exposure: 'private',
        origin: {
            feature: 'whiteboard',
            workspaceId: input.board.workspace_id,
            userId: input.userId,
            context: image.title
        },
        size: bytes.length
    });
    if (hit) throw new FeatureError('forbidden', `Image refusée : ${hit.label}.`);
}

/**
 * Une image arrive : vérifiée, comptée chez le propriétaire de l'espace
 * d'origine du tableau, soumise à la modération si elle est installée, puis
 * scellée dans le magasin. La ligne précède l'objet : un objet sans ligne serait
 * invisible au quota jusqu'au balayage.
 *
 * Celle d'un tableau scellé arrive déjà scellée par le navigateur : ni son
 * format ni son contenu ne se vérifient, et la modération ne la voit pas.
 */
export async function addFile(input: FileAddInput): Promise<{ created: boolean }> {
    const { repo, board, image } = input;
    if ('sealed' in image !== (board.board_key !== null)) {
        throw new FeatureError(
            'validation',
            board.board_key !== null
                ? 'Ce tableau est chiffré de bout en bout : ses images arrivent scellées par le navigateur.'
                : 'Ce tableau n’est pas chiffré de bout en bout : il ne reçoit pas d’image scellée.'
        );
    }
    const existing = await repo.files.find(board.id, input.fileId);
    if (existing !== null) {
        if (existing.orphaned_at !== null && !input.staged) {
            await repo.files.reconcileOrphans(board.id, [input.fileId], now());
        }
        return { created: false };
    }

    const runtime = whiteboard();
    if ((await runtime.storageProblem()) !== null) throw new FeatureError('conflict', STORAGE_REFUSAL);

    const bytes = 'sealed' in image ? decodeSealed(image.sealed) : decodeDataUrl(image.dataURL, image.mime);
    if (!('sealed' in image) && !looksLike(bytes, image.mime)) {
        throw new FeatureError('validation', 'Ce fichier n’est pas l’image annoncée.');
    }

    if (!input.staged) {
        await runtime
            .quotaFor(board.workspace_id)
            .assert('storage', async (owned) => (await repo.boards.storedBytesIn(owned)) + bytes.length);
    }

    if (!('sealed' in image)) await moderate(input, image, bytes);

    const objectKey = newObjectKey();
    let rowId: number;
    try {
        rowId = await repo.files.insert({
            boardId: board.id,
            fileId: input.fileId,
            mime: 'sealed' in image ? SEALED_MIME : image.mime,
            bytes: bytes.length,
            objectKey,
            at: now(),
            orphaned: input.staged
        });
    } catch (error) {
        // Deux onglets envoient la même image au même instant : l'autre a gagné.
        if ((error as { code?: string }).code === 'ER_DUP_ENTRY') return { created: false };
        throw error;
    }
    try {
        await runtime.objects.put(objectKey, sealStream(runtime.keys.files, once(bytes)));
    } catch (error) {
        await repo.files.deleteRow(rowId);
        throw error;
    }
    return { created: true };
}

/**
 * Des images d'un tableau, dans le budget d'une réponse ; au moins une quoi
 * qu'il arrive. Celles d'un tableau scellé sortent comme elles sont entrées.
 */
export async function readFiles(
    rows: readonly FileRow[],
    wanted: readonly string[]
): Promise<{ files: BoardFile[]; sealed: SealedFile[]; missing: string[]; more: string[] }> {
    const byId = new Map(rows.map((row) => [row.file_id, row]));
    const files: BoardFile[] = [];
    const sealed: SealedFile[] = [];
    const missing: string[] = [];
    const more: string[] = [];
    let chars = 0;
    for (const fileId of new Set(wanted)) {
        const row = byId.get(fileId);
        if (!row) {
            missing.push(fileId);
            continue;
        }
        if (files.length + sealed.length > 0 && chars >= FILES_BATCH_CHARS) {
            more.push(fileId);
            continue;
        }
        try {
            const bytes = await readFileBytes(row.object_key);
            if (row.mime === SEALED_MIME) {
                const data = bytes.toString('base64');
                chars += data.length;
                sealed.push({ id: row.file_id, data, created: Number(row.created) * 1000 });
                continue;
            }
            const dataURL = `data:${row.mime};base64,${bytes.toString('base64')}`;
            chars += dataURL.length;
            files.push({
                id: row.file_id,
                mimeType: row.mime as WhiteboardFileMime,
                dataURL,
                created: Number(row.created) * 1000
            });
        } catch {
            missing.push(fileId);
        }
    }
    return { files, sealed, missing, more };
}

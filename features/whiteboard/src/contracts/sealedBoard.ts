import {
    concat,
    CryptoFailure,
    fromBase64,
    fromUtf8,
    itemBytes,
    itemText,
    toBase64,
    utf8,
    type Bytes,
    type ItemCipher
} from '@deveye/types/crypto';

import {
    ELEMENT_MAX_CHARS,
    FILE_MAX_BYTES,
    fileIdSchema,
    fileMimeSchema,
    SEALED_ELEMENT,
    SEALED_ELEMENT_TYPE,
    SEALED_FILE,
    SEALED_LIVE,
    SEALED_PREVIEW,
    SEALED_TITLE,
    sceneElementSchema,
    sealedElementSchema,
    WHITEBOARD_TITLE_MAX,
    type BoardFile,
    type SceneElement,
    type SealedElement,
    type SealedFile,
    type WhiteboardFileMime
} from './domain';

/** Au-delà, un élément est compressé avant d'être scellé : un trait à main levée est une longue liste de points. */
const COMPRESS_FROM_BYTES = 1024;
const PLAIN = 0;
const DEFLATED = 1;
/** Ce qu'un élément décompressé ne dépasse pas : la borne d'un élément, à quatre octets le caractère. */
const ELEMENT_MAX_BYTES = ELEMENT_MAX_CHARS * 4;

const PREVIEW_URL = /^data:image\/(png|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
const DATA_URL = /^data:([a-z0-9.+/-]+);base64,([A-Za-z0-9+/]*={0,2})$/;

async function deflate(bytes: Bytes): Promise<Bytes> {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** `null` pour ce qui n'est pas compressé ainsi, ou qui dépasse `max` une fois ouvert. */
async function inflate(bytes: Bytes, max: number): Promise<Bytes | null> {
    const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    const parts: Uint8Array[] = [];
    let size = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) return concat(...parts);
            size += value.length;
            if (size > max) {
                await reader.cancel();
                return null;
            }
            parts.push(value);
        }
    } catch {
        return null;
    }
}

/** `null` pour ce que la clé du tableau n'ouvre pas. Une cryptographie indisponible reste une panne. */
async function opened<T>(attempt: Promise<T>): Promise<T | null> {
    try {
        return await attempt;
    } catch (e) {
        if (e instanceof CryptoFailure && e.reason !== 'unsupported') return null;
        throw e;
    }
}

/** L'image d'un tableau scellé, avant le sceau : son type, son identifiant chez Excalidraw, ses octets. */
function packFile(file: { id: string; mimeType: string; dataURL: string }): Bytes | null {
    const match = DATA_URL.exec(file.dataURL);
    const raw = match ? fromBase64(match[2] ?? '') : null;
    const mime = utf8(file.mimeType);
    const id = utf8(file.id);
    if (raw === null || mime.length > 255 || id.length > 255) return null;
    return concat(Uint8Array.of(mime.length), mime, Uint8Array.of(id.length), id, raw);
}

function unpackFile(bytes: Bytes): { id: string; mimeType: WhiteboardFileMime; raw: Bytes } | null {
    const mimeEnd = 1 + (bytes[0] ?? 0);
    const idEnd = mimeEnd + 1 + (bytes[mimeEnd] ?? 0);
    if (bytes.length <= idEnd) return null;
    const mime = fileMimeSchema.safeParse(fromUtf8(bytes.subarray(1, mimeEnd)));
    const id = fileIdSchema.safeParse(fromUtf8(bytes.subarray(mimeEnd + 1, idEnd)));
    if (!mime.success || !id.success) return null;
    return { id: id.data, mimeType: mime.data, raw: bytes.slice(idEnd) };
}

/**
 * Ce que le navigateur fait d'un tableau scellé, sous la clé de ce tableau :
 * sceller ce qui part, rouvrir ce qui arrive. Le serveur et les autres
 * participants ne sont crus que sur ce que la clé authentifie : une enveloppe
 * dont un champ en clair diffère de l'élément qu'elle scelle ne s'ouvre pas.
 *
 * L'identifiant d'une image chez Excalidraw est le condensé de son contenu,
 * qui la dirait à qui la connaît : le serveur n'en voit qu'un pseudonyme,
 * tiré ici et retenu par le codec le temps de la séance.
 */
export interface SealedBoardCodec {
    sealElement(el: SceneElement): Promise<SealedElement>;
    /** `null` : l'enveloppe ne s'ouvre pas, ou ne dit pas en clair ce qu'elle scelle. */
    openElement(envelope: SceneElement): Promise<SceneElement | null>;
    sealTitle(title: string): Promise<string>;
    /** `null` : le titre ne s'ouvre pas sous cette clé. */
    openTitle(sealed: string): Promise<string | null>;
    sealPreview(dataURL: string): Promise<string>;
    /** `null` : l'aperçu ne s'ouvre pas, ou n'est pas une image. */
    openPreview(sealed: string): Promise<string | null>;
    /** L'image scellée, en base64, sous le pseudonyme que le serveur lui connaîtra. `null` : pas une image lisible. */
    sealFile(file: {
        id: string;
        mimeType: string;
        dataURL: string;
    }): Promise<{ fileId: string; sealed: string } | null>;
    /** `null` : l'image ne s'ouvre pas sous cette clé, ou n'est pas celle qu'un élément lu attend sous ce pseudonyme. */
    openFile(file: SealedFile): Promise<BoardFile | null>;
    /** Le pseudonyme d'une image d'Excalidraw, tiré au besoin. */
    aliasOf(fileId: string): string;
    /** Une trame des curseurs, liée à la connexion qui la scelle : le serveur ne peut pas la prêter à un autre. */
    sealLive(plain: string, connId: string): Promise<string>;
    /** `null` : la trame ne s'ouvre pas sous cette clé, ou n'a pas été scellée par cette connexion. */
    openLive(sealed: string, connId: string): Promise<string | null>;
}

export function sealedBoardCodec(cipher: ItemCipher, drawAlias: () => string): SealedBoardCodec {
    const aliases = new Map<string, string>();
    const origins = new Map<string, string>();

    // Le dernier pseudonyme lu gagne : deux onglets qui collent la même image convergent.
    const remember = (fileId: string, alias: string): void => {
        aliases.set(fileId, alias);
        origins.set(alias, fileId);
    };

    const aliasOf = (fileId: string): string => {
        const known = aliases.get(fileId);
        if (known !== undefined) return known;
        const alias = drawAlias();
        remember(fileId, alias);
        return alias;
    };

    return {
        aliasOf,

        async sealElement(el) {
            const json = utf8(JSON.stringify(el));
            const packed =
                json.length > COMPRESS_FROM_BYTES
                    ? concat(Uint8Array.of(DEFLATED), await deflate(json))
                    : concat(Uint8Array.of(PLAIN), json);
            return {
                id: el.id,
                type: SEALED_ELEMENT_TYPE,
                version: el.version,
                versionNonce: el.versionNonce,
                isDeleted: el.isDeleted,
                ...(el.index === undefined ? {} : { index: el.index }),
                updated: el.updated,
                ...(typeof el.fileId === 'string' ? { fileId: aliasOf(el.fileId) } : {}),
                sealed: itemText(await cipher.sealBytes(packed, SEALED_ELEMENT, el.id))
            };
        },

        async openElement(envelope) {
            const parsed = sealedElementSchema.safeParse(envelope);
            const sealed = parsed.success ? itemBytes(parsed.data.sealed) : null;
            if (!parsed.success || sealed === null) return null;
            const env = parsed.data;
            const packed = await opened(cipher.openBytes(sealed, SEALED_ELEMENT, env.id));
            if (packed === null || packed.length < 2) return null;
            const body = packed.slice(1);
            const json =
                packed[0] === PLAIN ? body : packed[0] === DEFLATED ? await inflate(body, ELEMENT_MAX_BYTES) : null;
            if (json === null) return null;
            let clear: unknown;
            try {
                clear = JSON.parse(fromUtf8(json));
            } catch {
                return null;
            }
            const el = sceneElementSchema.safeParse(clear);
            if (!el.success || el.data.type === SEALED_ELEMENT_TYPE) return null;
            const same =
                el.data.id === env.id &&
                el.data.version === env.version &&
                el.data.versionNonce === env.versionNonce &&
                el.data.isDeleted === env.isDeleted &&
                (el.data.index ?? null) === (env.index ?? null) &&
                el.data.updated === env.updated;
            if (!same) return null;
            const fileId = typeof el.data.fileId === 'string' ? el.data.fileId : null;
            if ((fileId === null) !== (env.fileId == null)) return null;
            if (fileId !== null && env.fileId != null) remember(fileId, env.fileId);
            return el.data;
        },

        sealTitle: (title) => cipher.seal(title, SEALED_TITLE),

        async openTitle(sealed) {
            const title = await opened(cipher.open(sealed, SEALED_TITLE));
            return title === null ? null : title.slice(0, WHITEBOARD_TITLE_MAX);
        },

        sealPreview: (dataURL) => cipher.seal(dataURL, SEALED_PREVIEW),

        async openPreview(sealed) {
            const dataURL = await opened(cipher.open(sealed, SEALED_PREVIEW));
            return dataURL !== null && PREVIEW_URL.test(dataURL) ? dataURL : null;
        },

        async sealFile(file) {
            const packed = packFile(file);
            if (packed === null) return null;
            const fileId = aliasOf(file.id);
            return { fileId, sealed: toBase64(await cipher.sealBytes(packed, SEALED_FILE, fileId)) };
        },

        sealLive: (plain, connId) => cipher.seal(plain, SEALED_LIVE, connId),

        openLive: (sealed, connId) => opened(cipher.open(sealed, SEALED_LIVE, connId)),

        async openFile(file) {
            const sealed = fromBase64(file.data);
            const packed = sealed === null ? null : await opened(cipher.openBytes(sealed, SEALED_FILE, file.id));
            const image = packed === null ? null : unpackFile(packed);
            if (image === null || image.raw.length > FILE_MAX_BYTES) return null;
            // Une image rangée sous le pseudonyme d'une autre prendrait sa place dans le dessin.
            if (origins.get(file.id) !== image.id) return null;
            return {
                id: image.id,
                mimeType: image.mimeType,
                dataURL: `data:${image.mimeType};base64,${toBase64(image.raw)}`,
                created: file.created
            };
        }
    };
}

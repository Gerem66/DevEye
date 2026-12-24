import {
    isLiveSealed,
    liveCursorSchema,
    liveSayTextSchema,
    SAY_MAX_LENGTH,
    type LiveCursor,
    type LiveSealed
} from '@deveye/types';

/**
 * Ce qu'un canal scellé porte : la position et le texte de la bulle, scellés
 * par le codec que la vue donne avec sa surface, sous une clé que le serveur
 * n'a pas. Le clair est de taille fixe : la longueur d'une trame ne dit ni
 * l'ordre de grandeur d'une coordonnée, ni l'état du curseur, ni la longueur
 * du texte.
 */
export interface LiveCursorCodec {
    seal(plain: string): Promise<string>;
    /** `null` pour ce qui ne s'ouvre pas. `connId` : la connexion qui dit l'avoir scellé. */
    open(sealed: string, connId: string): Promise<string | null>;
}

/** Deux nombres à dix-sept chiffres, leur signe et leur exposant, et le plus long des états. */
const CURSOR_CHARS = 96;
/** Chaque caractère du texte écrit `\uXXXX`, entre ses guillemets. */
const SAY_CHARS = SAY_MAX_LENGTH * 6 + 2;

/** En ASCII seul : un caractère du clair vaut un octet, quel que soit le texte. */
function ascii(text: string): string {
    return JSON.stringify(text).replace(
        /[\u007f-\uffff]/g,
        (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`
    );
}

async function opened(codec: LiveCursorCodec, sealed: string, connId: string): Promise<unknown> {
    try {
        const plain = await codec.open(sealed, connId);
        return plain === null ? undefined : JSON.parse(plain);
    } catch {
        return undefined;
    }
}

export function sealCursor(codec: LiveCursorCodec, cursor: LiveCursor): Promise<string> {
    return codec.seal(JSON.stringify({ x: cursor.x, y: cursor.y, kind: cursor.kind }).padEnd(CURSOR_CHARS));
}

/** `null` pour ce qui ne s'ouvre pas, ou n'est pas une position. */
export async function openCursor(codec: LiveCursorCodec, sealed: string, connId: string): Promise<LiveCursor | null> {
    const cursor = liveCursorSchema.safeParse(await opened(codec, sealed, connId));
    return cursor.success ? cursor.data : null;
}

export function sealSay(codec: LiveCursorCodec, text: string): Promise<string> {
    return codec.seal(ascii(text).padEnd(SAY_CHARS));
}

/** `null` pour ce qui ne s'ouvre pas, ou n'est pas le texte d'une bulle. */
export async function openSay(codec: LiveCursorCodec, sealed: string, connId: string): Promise<string | null> {
    const text = liveSayTextSchema.safeParse(await opened(codec, sealed, connId));
    return text.success ? text.data : null;
}

/**
 * Ouvre ce qu'une trame porte de scellé et laisse le reste tel quel. Ce qui ne
 * s'ouvre pas, ou arrive scellé sans codec pour l'ouvrir, sort de la liste.
 */
export async function openEach<E extends { connId: string }, V>(
    entries: readonly E[],
    read: (entry: E) => V | LiveSealed,
    codec: LiveCursorCodec | null,
    open: (codec: LiveCursorCodec, sealed: string, connId: string) => Promise<V | null>
): Promise<{ entry: E; value: V }[]> {
    const out = await Promise.all(
        entries.map(async (entry) => {
            const value = read(entry);
            if (!isLiveSealed(value)) return { entry, value };
            const clear = codec === null ? null : await open(codec, value.sealed, entry.connId);
            return clear === null ? null : { entry, value: clear };
        })
    );
    return out.filter((one) => one !== null);
}

/**
 * Le sceau est asynchrone : les trames partent dans l'ordre où elles ont été
 * demandées, et celle dont le sceau échoue ne part pas.
 */
export function inOrder(): (job: () => Promise<void>) => void {
    let tail = Promise.resolve();
    return (job) => {
        tail = tail.then(job).catch(() => undefined);
    };
}

/**
 * Ce qui poste les trames d'une surface : telles quelles sans codec, scellées
 * sinon. Sous un codec rien ne part en clair, et le retrait (`null`) attend
 * son tour derrière les sceaux en cours.
 */
export function sealedPoster<T>(
    codec: LiveCursorCodec | null,
    seal: (codec: LiveCursorCodec, value: T) => Promise<string>,
    send: (value: T | LiveSealed | null) => void,
    lane: (job: () => Promise<void>) => void = inOrder()
): (value: T | null) => void {
    if (codec === null) return send;
    return (value) => lane(async () => send(value === null ? null : { sealed: await seal(codec, value) }));
}

/**
 * Le rang d'une trame reçue : une ouverture qui finit après celle d'une trame
 * plus récente ne s'applique pas.
 */
export function latestWins(): { next(): number; settle(rank: number): boolean } {
    let issued = 0;
    let applied = 0;
    return {
        next: () => ++issued,
        settle(rank) {
            if (rank < applied) return false;
            applied = rank;
            return true;
        }
    };
}

/**
 * Où s'écrit un téléchargement pendant qu'il arrive. Ses octets s'amassent
 * par segments, et chaque segment plein part dans le stockage privé du
 * navigateur (OPFS) : le fichier rendu se relit depuis le disque, sans jamais
 * tenir entier en mémoire. Là où ce stockage manque (contexte non sûr,
 * navigation privée, quota atteint), les segments restent en mémoire.
 */

/** Ce qui tient en mémoire avant de partir sur le disque. */
export const SEGMENT_BYTES = 32 * 1024 * 1024;

const FOLDER = 'deveye-downloads';
/** Le temps laissé au navigateur pour copier un fichier rendu dans ses téléchargements. */
export const KEPT_MS = 30 * 60_000;

/** Les segments d'un téléchargement, sur le disque. */
export interface SegmentStore {
    /** Écrit un segment, et le rend adossé à son fichier. */
    put(segment: Blob): Promise<Blob>;
    /** Le fichier est rendu : ses segments restent le temps que le navigateur les copie. */
    release(): void;
    /** Retire ce qui a été écrit. */
    remove(): Promise<void>;
}

export interface DownloadSink {
    /** Résolu quand les octets sont pris : la machine n'envoie pas plus vite que le disque n'écrit. */
    write(bytes: Uint8Array): Promise<void>;
    /** Le fichier entier. */
    finish(): Blob;
    /** Le téléchargement n'ira pas au bout : rien n'en reste. */
    discard(): void;
}

export function downloadSink(
    openStore: () => Promise<SegmentStore | null> = openBrowserStore,
    segmentBytes = SEGMENT_BYTES
): DownloadSink {
    let pending: Uint8Array[] = [];
    let pendingBytes = 0;
    const segments: Blob[] = [];
    /** `undefined` tant qu'aucun segment n'est parti : un petit fichier n'ouvre rien. */
    let store: SegmentStore | null | undefined;
    let onDisk = true;
    let flushing: Promise<void> = Promise.resolve();
    let discarded = false;

    const flush = async (): Promise<void> => {
        const segment = new Blob(pending as BlobPart[]);
        pending = [];
        pendingBytes = 0;
        if (store === undefined) store = await openStore().catch(() => null);
        if (store && onDisk) {
            try {
                segments.push(await store.put(segment));
                return;
            } catch {
                // Le disque ne prend plus rien : ce qui s'y trouve se relit toujours, la suite reste en mémoire.
                onDisk = false;
            }
        }
        segments.push(segment);
    };

    return {
        async write(bytes) {
            if (discarded) return;
            pending.push(bytes);
            pendingBytes += bytes.length;
            if (pendingBytes < segmentBytes) return;
            flushing = flush();
            await flushing;
        },
        finish() {
            store?.release();
            return new Blob([...segments, ...pending] as BlobPart[]);
        },
        discard() {
            discarded = true;
            // Derrière le segment en cours d'écriture, qui sinon recréerait son fichier.
            void flushing.catch(() => undefined).then(() => store?.remove());
        }
    };
}

/** Ce qu'il faut du navigateur : son stockage privé et ses verrous. */
export interface StoreHost {
    directory(): Promise<FileSystemDirectoryHandle>;
    locks: Pick<LockManager, 'request' | 'query'>;
}

function browserHost(): StoreHost | null {
    if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory || !navigator.locks) return null;
    return { directory: () => navigator.storage.getDirectory(), locks: navigator.locks };
}

const lockName = (download: string): string => `deveye-download-${download}`;

/** Prend un verrou et le tient jusqu'à l'appel de ce qu'il rend. L'onglet qui se ferme le lâche. */
function hold(locks: StoreHost['locks'], name: string): Promise<() => void> {
    return new Promise((held, refused) => {
        locks.request(name, () => new Promise<void>((release) => held(release))).catch(refused);
    });
}

/**
 * Le dossier d'un téléchargement dans le stockage privé du navigateur, sous un
 * verrou tenu tant qu'il arrive. `null` là où ce stockage ne s'ouvre pas.
 */
export async function openBrowserStore(host: StoreHost | null = browserHost()): Promise<SegmentStore | null> {
    if (!host) return null;
    await sweepDownloads(host);
    const root = await (await host.directory()).getDirectoryHandle(FOLDER, { create: true });
    const name = crypto.randomUUID();
    const release = await hold(host.locks, lockName(name));
    let dir: FileSystemDirectoryHandle;
    try {
        dir = await root.getDirectoryHandle(name, { create: true });
    } catch (e) {
        release();
        throw e;
    }
    let count = 0;
    return {
        async put(segment) {
            const file = await dir.getFileHandle(String(count++), { create: true });
            const writable = await file.createWritable();
            await writable.write(segment);
            await writable.close();
            return file.getFile();
        },
        release() {
            release();
            setTimeout(() => void sweepDownloads(host), KEPT_MS + 1000);
        },
        async remove() {
            release();
            await root.removeEntry(name, { recursive: true }).catch(() => undefined);
        }
    };
}

/**
 * Retire ce que des téléchargements ont laissé sur le disque. Restent celui
 * qui arrive encore, dans cet onglet ou un autre (son verrou est tenu), et
 * celui qui vient d'être rendu, que le navigateur copie peut-être encore.
 */
export async function sweepDownloads(host: StoreHost | null = browserHost()): Promise<void> {
    if (!host) return;
    try {
        const root = await (await host.directory()).getDirectoryHandle(FOLDER);
        const held = new Set((await host.locks.query()).held?.map((lock) => lock.name));
        const stale: string[] = [];
        for await (const [name, entry] of entriesOf(root)) {
            if (held.has(lockName(name))) continue;
            if (
                entry.kind === 'directory' &&
                (await lastWrite(entry as FileSystemDirectoryHandle)) > Date.now() - KEPT_MS
            ) {
                continue;
            }
            stale.push(name);
        }
        for (const name of stale) await root.removeEntry(name, { recursive: true });
    } catch {
        // Rien à retirer, ou un stockage qui se refuse : le prochain passage réessaiera.
    }
}

/** Typé ici : les modules compilent ce fichier sans `DOM.AsyncIterable`. */
const entriesOf = (dir: FileSystemDirectoryHandle): AsyncIterable<[string, FileSystemHandle]> =>
    (dir as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries();

async function lastWrite(dir: FileSystemDirectoryHandle): Promise<number> {
    let last = 0;
    for await (const [, entry] of entriesOf(dir)) {
        if (entry.kind !== 'file') continue;
        last = Math.max(last, (await (entry as FileSystemFileHandle).getFile()).lastModified);
    }
    return last;
}

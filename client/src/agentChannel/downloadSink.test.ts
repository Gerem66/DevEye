import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
    downloadSink,
    KEPT_MS,
    openBrowserStore,
    sweepDownloads,
    type SegmentStore,
    type StoreHost
} from './downloadSink';

/**
 * Le puits d'un téléchargement : ce qui part sur le disque et quand, ce qui
 * reste en mémoire quand le disque se refuse, et ce que le stockage privé du
 * navigateur garde ou retire d'un téléchargement fini, abandonné ou en cours.
 */

const bytesOf = async (blob: Blob): Promise<number[]> => [...new Uint8Array(await blob.arrayBuffer())];
const range = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i);
/** Laisse passer ce qui attend derrière des promesses déjà résolues. */
const turn = (): Promise<void> => new Promise((done) => setImmediate(done));

/** Un disque joué ici : il garde ce qu'on lui écrit, et dit ce qu'on lui a demandé. */
function disk(refuseFrom = Infinity) {
    const calls = { put: [] as number[], release: 0, remove: 0 };
    const store: SegmentStore = {
        async put(segment) {
            calls.put.push(segment.size);
            if (calls.put.length >= refuseFrom) throw new Error('QuotaExceededError');
            return new Blob([segment]);
        },
        release: () => void (calls.release += 1),
        remove: async () => void (calls.remove += 1)
    };
    return { store, calls };
}

describe('le puits d’un téléchargement', () => {
    it('un petit fichier n’ouvre aucun stockage', async () => {
        const sink = downloadSink(() => assert.fail('rien ne s’ouvre'), 100);
        await sink.write(Uint8Array.of(1, 2, 3));
        await sink.write(new Uint8Array(0));
        await sink.write(Uint8Array.of(4));
        assert.deepEqual(await bytesOf(sink.finish()), [1, 2, 3, 4]);
    });

    it('chaque segment plein part sur le disque, et le fichier se relit dans l’ordre', async () => {
        const { store, calls } = disk();
        const sink = downloadSink(async () => store, 4);
        for (const piece of [[1, 2, 3], [4, 5], [6], [7, 8, 9, 10, 11], [12]]) await sink.write(Uint8Array.from(piece));

        assert.deepEqual(calls.put, [5, 6]);
        assert.deepEqual(await bytesOf(sink.finish()), range(1, 12));
        assert.deepEqual([calls.release, calls.remove], [1, 0]);
    });

    it('sans stockage, ou quand le disque se refuse, la suite reste en mémoire', async () => {
        const refused = disk(2);
        const openings: (() => Promise<SegmentStore | null>)[] = [
            async () => null,
            () => Promise.reject(new Error('SecurityError')),
            async () => refused.store
        ];
        for (const open of openings) {
            const sink = downloadSink(open, 2);
            for (const piece of [[1, 2], [3, 4], [5, 6], [7]]) await sink.write(Uint8Array.from(piece));
            assert.deepEqual(await bytesOf(sink.finish()), range(1, 7));
        }
        // Le premier segment est resté sur le disque, et le disque n'est plus sollicité après son refus.
        assert.deepEqual(refused.calls.put, [2, 2]);
        assert.equal(refused.calls.release, 1);
    });

    it('un téléchargement abandonné ne laisse rien, même pendant une écriture', async () => {
        const { store, calls } = disk();
        let written = (): void => undefined;
        const slow: SegmentStore = {
            ...store,
            put: (segment) => new Promise((done) => (written = () => done(segment)))
        };
        const sink = downloadSink(async () => slow, 2);
        const writing = sink.write(Uint8Array.of(1, 2));
        await turn();
        sink.discard();
        await turn();
        assert.equal(calls.remove, 0, 'le segment en cours s’écrit encore');

        written();
        await writing;
        await turn();
        assert.equal(calls.remove, 1);
        await sink.write(Uint8Array.of(3, 4));
        assert.equal(calls.remove, 1);
    });
});

class FakeFile {
    readonly kind = 'file';
    content = new Blob([]);
    lastModified = 0;
    constructor(private readonly disk: { full: boolean }) {}
    async createWritable() {
        const written: Blob[] = [];
        return {
            write: async (data: Blob) => {
                if (this.disk.full) throw new DOMException('plein', 'QuotaExceededError');
                written.push(data);
            },
            close: async () => {
                this.content = new Blob(written);
                this.lastModified = Date.now();
            }
        };
    }
    async getFile() {
        return new File([this.content], 'segment', { lastModified: this.lastModified });
    }
}

class FakeDirectory {
    readonly kind = 'directory';
    readonly children = new Map<string, FakeDirectory | FakeFile>();
    constructor(private readonly disk: { full: boolean }) {}
    private child<T extends FakeDirectory | FakeFile>(name: string, create: boolean, make: () => T): T {
        const found = this.children.get(name);
        if (found) return found as T;
        if (!create) throw new DOMException(name, 'NotFoundError');
        const made = make();
        this.children.set(name, made);
        return made;
    }
    async getDirectoryHandle(name: string, options?: { create?: boolean }) {
        return this.child(name, options?.create === true, () => new FakeDirectory(this.disk));
    }
    async getFileHandle(name: string, options?: { create?: boolean }) {
        return this.child(name, options?.create === true, () => new FakeFile(this.disk));
    }
    async removeEntry(name: string) {
        if (!this.children.delete(name)) throw new DOMException(name, 'NotFoundError');
    }
    async *entries() {
        yield* this.children.entries();
    }
}

/** Le stockage privé et les verrous d'un navigateur, partagés par ses onglets. */
function browser() {
    const disk = { full: false };
    const root = new FakeDirectory(disk);
    const held = new Set<string>();
    const host = {
        directory: async () => root,
        locks: {
            async request(name: string, callback: () => Promise<void>) {
                held.add(name);
                try {
                    await callback();
                } finally {
                    held.delete(name);
                }
            },
            query: async () => ({ held: [...held].map((name) => ({ name })) })
        }
    } as unknown as StoreHost;
    const downloads = (): string[] => {
        const folder = root.children.get('deveye-downloads');
        return folder instanceof FakeDirectory ? [...folder.children.keys()] : [];
    };
    return { host, disk, root, held, downloads };
}

describe('le stockage privé du navigateur', () => {
    it('ne s’ouvre pas là où le navigateur n’en a pas', async () => {
        assert.equal(await openBrowserStore(null), null);
        await sweepDownloads(null);
    });

    it('garde un téléchargement tant qu’il arrive, puis le temps que le navigateur le copie', async (t) => {
        t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_700_000_000_000 });
        const { host, held, downloads } = browser();
        const store = (await openBrowserStore(host)) ?? assert.fail('le stockage s’ouvre');
        assert.equal(held.size, 1);

        const first = await store.put(new Blob([Uint8Array.of(1, 2)]));
        const second = await store.put(new Blob([Uint8Array.of(3)]));
        assert.deepEqual(await bytesOf(new Blob([first, second])), [1, 2, 3]);
        assert.equal(downloads().length, 1);

        // Un autre onglet passe le balai des heures plus tard : le verrou est tenu.
        t.mock.timers.tick(4 * KEPT_MS);
        await sweepDownloads(host);
        assert.equal(downloads().length, 1);

        // Rendu : le verrou est lâché, les segments restent le temps de la copie.
        await store.put(new Blob([Uint8Array.of(4)]));
        store.release();
        await turn();
        assert.equal(held.size, 0);
        t.mock.timers.tick(KEPT_MS - 1000);
        await sweepDownloads(host);
        assert.equal(downloads().length, 1);

        t.mock.timers.tick(2000);
        await turn();
        assert.deepEqual(downloads(), []);
    });

    it('retire au passage ce qu’un onglet fermé a laissé', async (t) => {
        t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_700_000_000_000 });
        const { host, held, downloads } = browser();
        const left = (await openBrowserStore(host)) ?? assert.fail('le stockage s’ouvre');
        await left.put(new Blob(['x']));
        // L'onglet se ferme : son verrou tombe, ses segments restent.
        held.clear();
        const [orphan] = downloads();

        // Trop tôt : le navigateur copie peut-être encore ce fichier.
        const soon = (await openBrowserStore(host)) ?? assert.fail('le stockage s’ouvre');
        assert.equal(downloads().length, 2);
        await soon.remove();
        assert.deepEqual(downloads(), [orphan]);

        t.mock.timers.tick(KEPT_MS + 1);
        const later = (await openBrowserStore(host)) ?? assert.fail('le stockage s’ouvre');
        assert.equal(downloads().length, 1);
        assert.ok(!downloads().includes(orphan));
        await later.remove();
        assert.deepEqual(downloads(), []);
        assert.equal(held.size, 0);
    });

    it('un disque plein laisse le téléchargement finir en mémoire', async () => {
        const { host, disk, downloads } = browser();
        const sink = downloadSink(() => openBrowserStore(host), 2);
        await sink.write(Uint8Array.of(1, 2));
        disk.full = true;
        await sink.write(Uint8Array.of(3, 4));
        await sink.write(Uint8Array.of(5));
        assert.equal(downloads().length, 1);
        sink.discard();
        await turn();
        assert.deepEqual(downloads(), []);
    });
});

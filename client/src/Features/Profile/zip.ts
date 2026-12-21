/**
 * Une archive zip assemblée dans le navigateur, sans compression : celle qu'il
 * écrit à côté de l'export du serveur, et que le serveur ne voit pas. Chaque
 * morceau reçu devient une part de `Blob`, que le navigateur range où il
 * veut : rien n'attend en mémoire d'un seul tenant.
 */

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
/** Noms en UTF-8. */
const FLAGS = 0x0800;
const VERSION = 20;
/** `-rw-r--r--`, dit par un créateur Unix : sans lui, certains outils extraient des fichiers sans droit de lecture. */
const EXTERNAL_ATTRS = (0o100644 << 16) >>> 0;
const MADE_BY = (3 << 8) | VERSION;
/** Au-delà, il faudrait ZIP64, qu'un `Blob` de cette taille ne justifie pas. */
const MAX_BYTES = 0xffffffff;
const MAX_ENTRIES = 0xffff;

const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
        let c = n;
        for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        table[n] = c >>> 0;
    }
    return table;
})();

function crc32(bytes: Uint8Array, seed: number): number {
    let c = seed ^ 0xffffffff;
    for (let i = 0; i < bytes.length; i += 1) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}

function dosTime(d: Date): { time: number; date: number } {
    const year = Math.max(1980, d.getFullYear());
    return {
        time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
        date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()
    };
}

interface Entry {
    name: Uint8Array;
    time: number;
    date: number;
    crc: number;
    size: number;
    offset: number;
}

export class ZipTooLarge extends Error {
    constructor() {
        super('Archive trop volumineuse pour être écrite par le navigateur.');
    }
}

export class BrowserZip {
    private readonly parts: BlobPart[] = [];
    private readonly entries: Entry[] = [];
    private offset = 0;

    get count(): number {
        return this.entries.length;
    }

    /** Une entrée dont la source échoue n'entre pas dans l'archive : ce qui en était passé est retiré. */
    async add(
        name: string,
        source: Uint8Array | AsyncIterable<Uint8Array>,
        opts: { mtime?: Date } = {}
    ): Promise<void> {
        if (this.entries.length >= MAX_ENTRIES) throw new ZipTooLarge();
        const encoded = new TextEncoder().encode(name);
        const { time, date } = dosTime(opts.mtime ?? new Date());
        const start = this.parts.length;
        const offset = this.offset;
        // L'en-tête précède les données, mais ne se connaît qu'après elles.
        this.parts.push('');
        let crc = 0;
        let size = 0;
        try {
            for await (const chunk of source instanceof Uint8Array ? [source] : source) {
                if (chunk.length === 0) continue;
                crc = crc32(chunk, crc);
                size += chunk.length;
                if (offset + 30 + encoded.length + size > MAX_BYTES) throw new ZipTooLarge();
                this.parts.push(new Blob([chunk as BlobPart]));
            }
        } catch (e) {
            this.parts.length = start;
            throw e;
        }
        const header = new DataView(new ArrayBuffer(30));
        header.setUint32(0, LOCAL, true);
        header.setUint16(4, VERSION, true);
        header.setUint16(6, FLAGS, true);
        header.setUint16(10, time, true);
        header.setUint16(12, date, true);
        header.setUint32(14, crc, true);
        header.setUint32(18, size, true);
        header.setUint32(22, size, true);
        header.setUint16(26, encoded.length, true);
        this.parts[start] = new Blob([header, encoded as BlobPart]);
        this.offset = offset + 30 + encoded.length + size;
        this.entries.push({ name: encoded, time, date, crc, size, offset });
    }

    /** Le répertoire central et la fin d'archive. Rien ne s'ajoute après. */
    finish(): Blob {
        const start = this.offset;
        let size = 0;
        for (const entry of this.entries) {
            const record = new DataView(new ArrayBuffer(46));
            record.setUint32(0, CENTRAL, true);
            record.setUint16(4, MADE_BY, true);
            record.setUint16(6, VERSION, true);
            record.setUint16(8, FLAGS, true);
            record.setUint16(12, entry.time, true);
            record.setUint16(14, entry.date, true);
            record.setUint32(16, entry.crc, true);
            record.setUint32(20, entry.size, true);
            record.setUint32(24, entry.size, true);
            record.setUint16(28, entry.name.length, true);
            record.setUint32(38, EXTERNAL_ATTRS, true);
            record.setUint32(42, entry.offset, true);
            this.parts.push(record, entry.name as BlobPart);
            size += 46 + entry.name.length;
        }
        if (start + size > MAX_BYTES) throw new ZipTooLarge();
        const end = new DataView(new ArrayBuffer(22));
        end.setUint32(0, END, true);
        end.setUint16(8, this.entries.length, true);
        end.setUint16(10, this.entries.length, true);
        end.setUint32(12, size, true);
        end.setUint32(16, start, true);
        this.parts.push(end);
        return new Blob(this.parts, { type: 'application/zip' });
    }
}

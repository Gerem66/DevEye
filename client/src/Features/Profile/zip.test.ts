import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { crc32 } from 'node:zlib';

import { BrowserZip } from './zip';

interface Read {
    name: string;
    bytes: Uint8Array;
    crc: number;
    date: number;
}

/** Relit une archive par son répertoire central, comme un outil d'extraction. */
async function read(blob: Blob): Promise<Read[]> {
    const all = new Uint8Array(await blob.arrayBuffer());
    const view = new DataView(all.buffer);
    const end = all.length - 22;
    assert.equal(view.getUint32(end, true), 0x06054b50);
    const count = view.getUint16(end + 10, true);
    let at = view.getUint32(end + 16, true);
    const out: Read[] = [];
    for (let i = 0; i < count; i += 1) {
        assert.equal(view.getUint32(at, true), 0x02014b50);
        const size = view.getUint32(at + 24, true);
        const nameLength = view.getUint16(at + 28, true);
        const local = view.getUint32(at + 42, true);
        const name = new TextDecoder().decode(all.subarray(at + 46, at + 46 + nameLength));
        assert.equal(view.getUint32(local, true), 0x04034b50);
        assert.equal(view.getUint32(local + 14, true), view.getUint32(at + 16, true));
        assert.equal(view.getUint32(local + 18, true), size);
        const start = local + 30 + view.getUint16(local + 26, true);
        out.push({
            name,
            bytes: all.slice(start, start + size),
            crc: view.getUint32(at + 16, true),
            date: view.getUint16(at + 14, true)
        });
        at += 46 + nameLength;
    }
    assert.equal(at, end);
    return out;
}

const text = (s: string): Uint8Array => new TextEncoder().encode(s);

describe('l’archive écrite par le navigateur', () => {
    it('se relit entrée par entrée, noms accentués et sommes de contrôle comprises', async () => {
        const zip = new BrowserZip();
        await zip.add('Espaces/Équipe/Tableau blanc/Été (3).excalidraw', text('{"type":"excalidraw"}'));
        await zip.add(
            'navigateur.json',
            (async function* () {
                yield text('{"a":');
                yield new Uint8Array(0);
                yield text('1}');
            })(),
            { mtime: new Date(2026, 4, 17, 10, 30, 0) }
        );
        const entries = await read(zip.finish());
        assert.deepEqual(
            entries.map((e) => e.name),
            ['Espaces/Équipe/Tableau blanc/Été (3).excalidraw', 'navigateur.json']
        );
        assert.equal(new TextDecoder().decode(entries[1].bytes), '{"a":1}');
        for (const entry of entries) assert.equal(entry.crc, crc32(entry.bytes));
        assert.equal(entries[1].date, ((2026 - 1980) << 9) | (5 << 5) | 17);
        assert.equal(zip.count, 2);
    });

    it('retire une entrée dont la source échoue, et garde les autres', async () => {
        const zip = new BrowserZip();
        await zip.add('avant.txt', text('avant'));
        await assert.rejects(
            zip.add(
                'cassé.txt',
                (async function* () {
                    yield text('début');
                    throw new Error('source perdue');
                })()
            ),
            /source perdue/
        );
        await zip.add('après.txt', text('après'));
        const entries = await read(zip.finish());
        assert.deepEqual(
            entries.map((e) => [e.name, new TextDecoder().decode(e.bytes)]),
            [
                ['avant.txt', 'avant'],
                ['après.txt', 'après']
            ]
        );
    });

    it('rend une archive vide lisible', async () => {
        assert.deepEqual(await read(new BrowserZip().finish()), []);
    });
});

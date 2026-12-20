import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AGENT_FILES_DOWNLOAD, STREAM_PIECE_BYTES, streamMessage, type FileListing } from '@deveye/types';

import { fileStreams, type FileCommand } from './fileStreams';
import { exchangeStream } from './streams';
import type { AgentChannel, AgentChannelRequest } from './transport';

/**
 * Les gestes de fichiers, face à une machine jouée ici : ce qu'ils demandent
 * à l'ouverture du canal, comment ils relisent ce qu'elle envoie, et ce qu'ils
 * font d'une fin en erreur ou d'un canal coupé.
 */

const DEVICE = '11111111-1111-4111-8111-111111111111';
const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);
const utf8 = (value: string): Uint8Array => new TextEncoder().encode(value);

class DeviceError extends Error {}

interface Opened {
    request: AgentChannelRequest;
    command: FileCommand;
    path: string;
    /** Ce que le navigateur a envoyé sur le canal, et s'il a marqué sa fin. */
    sent: { plain: Uint8Array; last: boolean }[];
    closed: boolean;
}

/** Une machine : `answer` reçoit le canal ouvert et y joue sa réponse. */
function machine(answer: (opened: Opened) => void | Promise<void>) {
    const opened: Opened[] = [];
    const files = fileStreams({
        async openChannel(request) {
            const mine: Opened = { request, command: 'agent.filesList', path: '', sent: [], closed: false };
            opened.push(mine);
            const channel: AgentChannel = {
                send: async (plain, last = false) => void mine.sent.push({ plain, last }),
                close: () => void (mine.closed = true)
            };
            await request.open({ channelId: 'c', opening: 'o' });
            // Après le retour : le geste a alors le canal en main, comme dans la page.
            queueMicrotask(() => void answer(mine));
            return channel;
        },
        async send(command, input) {
            const mine = opened.at(-1) ?? assert.fail('aucun canal');
            mine.command = command;
            mine.path = input.path;
            assert.deepEqual([input.deviceId, input.channelId, input.opening], [DEVICE, 'c', 'o']);
            return { answer: 'a' };
        },
        deviceError: (message) => new DeviceError(message)
    });
    return { files, opened };
}

/** Envoie un corps en JSON, coupé en pièces de `size` octets, puis sa fin. */
async function reply(opened: Opened, body: unknown, size = 7): Promise<void> {
    const bytes = utf8(JSON.stringify(body));
    for (let at = 0; at < bytes.length; at += size) {
        await opened.request.onMessage(streamMessage.piece(bytes.subarray(at, at + size)), false);
    }
    await opened.request.onMessage(streamMessage.end(), true);
}

const LISTING: FileListing = {
    path: '/srv/été',
    parent: '/srv',
    entries: [{ name: 'notes.txt', kind: 'file', size: 12, mtime: 1_700_000_000_000, mode: 0o644 }]
};

describe('les fichiers d’une machine par un canal', () => {
    it('une liste se relit entière, quel que soit le découpage, sur le canal de son ordre', async () => {
        const { files, opened } = machine((o) => reply(o, LISTING));
        assert.deepEqual(await files.list(DEVICE, '/srv/été'), LISTING);

        const [o] = opened;
        assert.equal(o.command, 'agent.filesList');
        assert.equal(o.request.kind, 'files.list');
        assert.deepEqual(o.request.clear, ['/srv/été']);
        assert.equal(o.request.payload, undefined);
        assert.equal(o.closed, true, 'le canal se ferme une fois la réponse lue');
    });

    it('le filtre d’une recherche part scellé dans l’ouverture, pas dans la commande', async () => {
        const hit = { path: '/etc/hosts', name: 'hosts', kind: 'file', size: 9, mtime: null };
        const { files, opened } = machine((o) => reply(o, { matches: [hit], truncated: true }));
        const found = await files.search(DEVICE, '/etc', { field: 'content', query: 'mot de passe' });

        assert.deepEqual(found, { matches: [hit], truncated: true });
        assert.equal(opened[0].request.kind, 'files.search');
        assert.deepEqual(JSON.parse(text(opened[0].request.payload ?? new Uint8Array())), {
            field: 'content',
            query: 'mot de passe'
        });
        assert.equal(opened[0].path, '/etc');
    });

    it('une analyse rend ses lignes', async () => {
        const entries = [{ name: 'www', kind: 'dir', totalSize: 4096, partial: false }];
        const { files, opened } = machine((o) => reply(o, entries));
        assert.deepEqual(await files.analyze(DEVICE, '/srv'), entries);
        assert.equal(opened[0].request.kind, 'files.analyze');
    });

    it('ce que la machine dit avoir raté, une réponse illisible et un canal coupé sont des échecs', async () => {
        const refused = machine(async (o) => {
            await o.request.onMessage(streamMessage.end({ error: 'Permission denied (os error 13)' }), true);
        });
        await assert.rejects(
            refused.files.list(DEVICE, '/root'),
            (e) => e instanceof DeviceError && /13/.test(e.message)
        );

        const garbled = machine((o) => reply(o, { entries: 'pas une liste' }));
        await assert.rejects(garbled.files.list(DEVICE, '/'), /illisible/);

        const unknown = machine(async (o) => void (await o.request.onMessage(Uint8Array.of(9, 9), false)));
        await assert.rejects(unknown.files.list(DEVICE, '/'), /illisible/);

        // Des pièces sont arrivées, jamais la fin : ce qui manque ne se devine pas.
        const cut = machine(async (o) => {
            await o.request.onMessage(streamMessage.piece(utf8('{"path":"/",')), false);
            o.request.onClose(null);
        });
        await assert.rejects(cut.files.list(DEVICE, '/'), /coupée avant sa fin/);

        const closed = machine((o) => o.request.onClose('La machine s’est déconnectée.'));
        await assert.rejects(closed.files.download(DEVICE, '/x'), /déconnectée/);
    });

    it('un téléchargement rend les octets dans l’ordre, et dit où il en est', async () => {
        const pieces = [Uint8Array.of(1, 2, 3), new Uint8Array(0), Uint8Array.of(4), Uint8Array.of(5, 6)];
        const { files, opened } = machine(async (o) => {
            for (const piece of pieces) await o.request.onMessage(streamMessage.piece(piece), false);
            await o.request.onMessage(streamMessage.end(), true);
        });
        const progress: number[] = [];
        const blob = await files.download(DEVICE, '/srv/a.bin', { onProgress: (done) => void progress.push(done) });

        assert.deepEqual([...new Uint8Array(await blob.arrayBuffer())], [1, 2, 3, 4, 5, 6]);
        assert.deepEqual(progress, [3, 3, 4, 6]);
        assert.equal(opened[0].request.kind, 'files.download');
    });

    it('une pièce retient la suivante tant qu’elle n’est pas prise, et fait échouer le flux si elle ne s’écrit pas', async () => {
        const stream = (answer: (request: AgentChannelRequest) => Promise<void>) => {
            let closed = false;
            const deps = {
                async openChannel(request: AgentChannelRequest): Promise<AgentChannel> {
                    queueMicrotask(() => void answer(request));
                    return { send: async () => undefined, close: () => void (closed = true) };
                },
                deviceError: (message: string) => new DeviceError(message)
            };
            return { deps, closed: () => closed };
        };
        const order = {
            deviceId: DEVICE,
            kind: AGENT_FILES_DOWNLOAD,
            clear: ['/x'],
            open: async () => ({ answer: 'a' })
        };

        let take = (): void => undefined;
        const steps: string[] = [];
        const held = stream(async (request) => {
            const first = Promise.resolve(request.onMessage(streamMessage.piece(Uint8Array.of(1)), false));
            void first.then(() => steps.push('pièce prise'));
            await new Promise((turn) => setImmediate(turn));
            steps.push('la machine attend son crédit');
            take();
            await first;
            await request.onMessage(streamMessage.end(), true);
        });
        await exchangeStream(held.deps, order, { onPiece: () => new Promise<void>((done) => (take = done)) });
        assert.deepEqual(steps, ['la machine attend son crédit', 'pièce prise']);

        const full = stream(async (request) => {
            await request.onMessage(streamMessage.piece(Uint8Array.of(1)), false);
        });
        const refused = exchangeStream(full.deps, order, { onPiece: () => Promise.reject(new Error('disque plein')) });
        await assert.rejects(refused, /disque plein/);
        assert.equal(full.closed(), true);
    });

    it('un envoi part tranche par tranche, finit par sa fin, et attend le verdict de la machine', async () => {
        const size = STREAM_PIECE_BYTES + 10;
        const file = new Blob([Uint8Array.from({ length: size }, (_, i) => i % 251)]);
        let verdict: (o: Opened) => Promise<void> = async () => undefined;
        const { files, opened } = machine((o) => verdict(o));
        const progress: [number, number | null][] = [];

        // La machine ne répond qu'une fois la fin reçue.
        let landed = false;
        verdict = async (o) => {
            while (!o.sent.some((frame) => frame.last)) await new Promise((r) => setTimeout(r, 2));
            landed = true;
            await o.request.onMessage(streamMessage.end(), true);
        };
        await files.put(DEVICE, '/srv/envoi.bin', file, {
            onProgress: (done, total) => void progress.push([done, total])
        });

        assert.ok(landed);
        const [o] = opened;
        assert.equal(o.request.kind, 'files.put');
        assert.deepEqual(o.request.clear, ['/srv/envoi.bin']);
        assert.deepEqual(
            o.sent.map((frame) => [frame.plain.length, frame.last]),
            [
                [1 + STREAM_PIECE_BYTES, false],
                [1 + 10, false],
                [streamMessage.end().length, true]
            ]
        );
        const body = new Uint8Array([...o.sent[0].plain.subarray(1), ...o.sent[1].plain.subarray(1)]);
        assert.deepEqual(body, new Uint8Array(await file.arrayBuffer()));
        assert.deepEqual(progress, [
            [STREAM_PIECE_BYTES, size],
            [size, size]
        ]);

        // Un fichier vide n'a que sa fin ; un refus de la machine fait échouer l'envoi.
        const empty = machine(async (o) => {
            while (!o.sent.some((frame) => frame.last)) await new Promise((r) => setTimeout(r, 2));
            await o.request.onMessage(streamMessage.end(), true);
        });
        await empty.files.put(DEVICE, '/srv/vide', new Blob([]));
        assert.deepEqual(
            empty.opened[0].sent.map((frame) => frame.last),
            [true]
        );

        const refused = machine(async (o) => {
            await o.request.onMessage(streamMessage.end({ error: 'No space left on device' }), true);
        });
        await assert.rejects(refused.files.put(DEVICE, '/srv/x', new Blob(['x'])), /No space left/);
    });

    it('interrompre un transfert ferme son canal', async () => {
        const controller = new AbortController();
        const { files, opened } = machine(async (o) => {
            await o.request.onMessage(streamMessage.piece(Uint8Array.of(1)), false);
            controller.abort();
        });
        await assert.rejects(files.download(DEVICE, '/gros', { signal: controller.signal }), /interrompu/);
        assert.equal(opened[0].closed, true);

        const already = new AbortController();
        already.abort();
        const never = machine(() => assert.fail('aucun canal ne s’ouvre'));
        await assert.rejects(never.files.download(DEVICE, '/gros', { signal: already.signal }), /interrompu/);
        assert.equal(never.opened.length, 0);
    });
});

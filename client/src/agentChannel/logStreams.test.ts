import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { streamMessage, type DeviceLogLine, type DeviceLogSource } from '@deveye/types';

import { logStreams, type LogCommand } from './logStreams';
import type { AgentChannel, AgentChannelRequest } from './transport';

/**
 * Les journaux d'une machine, face à une machine jouée ici : ce que chaque
 * demande met en clair et ce qu'elle scelle à l'ouverture du canal, comment
 * la réponse se relit, et ce que devient une demande abandonnée.
 */

const DEVICE = '11111111-1111-4111-8111-111111111111';
const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);
const utf8 = (value: string): Uint8Array => new TextEncoder().encode(value);

class DeviceError extends Error {}

interface Opened {
    request: AgentChannelRequest;
    command: LogCommand | null;
    /** Les champs de la commande d'ouverture, tels que le serveur les voit. */
    input: Record<string, unknown>;
    closed: boolean;
}

/** Une machine : `answer` reçoit le canal ouvert et y joue sa réponse. */
function machine(answer: (opened: Opened) => void | Promise<void>) {
    const opened: Opened[] = [];
    const logs = logStreams({
        async openChannel(request) {
            const mine: Opened = { request, command: null, input: {}, closed: false };
            opened.push(mine);
            const channel: AgentChannel = {
                send: async () => assert.fail('une lecture de journal n’envoie rien sur son canal'),
                close: () => void (mine.closed = true)
            };
            await request.open({ channelId: 'c', opening: 'o' });
            queueMicrotask(() => void answer(mine));
            return channel;
        },
        async send(command, input) {
            const mine = opened.at(-1) ?? assert.fail('aucun canal');
            mine.command = command;
            mine.input = input;
            return { answer: 'a' };
        },
        deviceError: (message) => new DeviceError(message)
    });
    return { logs, opened };
}

/** Envoie un corps en JSON, coupé en pièces de `size` octets, puis sa fin. */
async function reply(opened: Opened, body: unknown, size = 9): Promise<void> {
    const bytes = utf8(JSON.stringify(body));
    for (let at = 0; at < bytes.length; at += size) {
        await opened.request.onMessage(streamMessage.piece(bytes.subarray(at, at + size)), false);
    }
    await opened.request.onMessage(streamMessage.end(), true);
}

const SOURCES: DeviceLogSource[] = [
    { id: 'journald', kind: 'journald', label: 'Journal système' },
    { id: 'docker:4f2a', kind: 'docker', label: 'coffre', detail: 'docker · coffre:1.2', running: true }
];

const LINES: DeviceLogLine[] = [
    { ts: 1_700_000_000_000, level: 'error', message: 'échec du déverrouillage', unit: 'coffre.service' },
    { ts: null, level: null, message: 'ligne sans date' }
];

describe('les journaux d’une machine par un canal', () => {
    it('l’inventaire des sources ne met rien en clair et ne scelle rien', async () => {
        const { logs, opened } = machine((o) => reply(o, SOURCES));
        assert.deepEqual(await logs.sources(DEVICE), SOURCES);

        const [o] = opened;
        assert.equal(o.command, 'agent.logSources');
        assert.equal(o.request.kind, 'log.sources');
        assert.deepEqual(o.request.clear, []);
        assert.equal(o.request.payload, undefined);
        assert.deepEqual(o.input, { deviceId: DEVICE, channelId: 'c', opening: 'o' });
        assert.equal(o.closed, true, 'le canal se ferme une fois la réponse lue');
    });

    it('la source, le filtre et la fenêtre d’une requête partent scellés, pas dans la commande', async () => {
        const { logs, opened } = machine((o) => reply(o, LINES));
        const query = {
            sourceId: 'docker:4f2a',
            filter: { search: 'déverrouillage', levelMin: 'warning' as const, since: 1_700_000_000 },
            limit: 500,
            offset: 1000,
            anchor: 'oldest' as const
        };
        assert.deepEqual(await logs.query(DEVICE, query), LINES);

        const [o] = opened;
        assert.equal(o.command, 'agent.logQuery');
        assert.equal(o.request.kind, 'log.query');
        assert.deepEqual(o.request.clear, []);
        assert.deepEqual(JSON.parse(text(o.request.payload ?? new Uint8Array())), query);
        // Le serveur ne reçoit que l'appareil et de quoi relayer la poignée de main.
        assert.deepEqual(o.input, { deviceId: DEVICE, channelId: 'c', opening: 'o' });
    });

    it('une demande hors bornes n’ouvre aucun canal', async () => {
        const { logs, opened } = machine(() => assert.fail('aucun canal ne s’ouvre'));
        await assert.rejects(logs.query(DEVICE, { sourceId: '' }), DeviceError);
        await assert.rejects(logs.query(DEVICE, { sourceId: 'journald', limit: 1_000_000 }), DeviceError);
        await assert.rejects(
            logs.query(DEVICE, { sourceId: 'journald', filter: { search: 'x'.repeat(501) } }),
            /trop longue/
        );
        assert.equal(opened.length, 0);
    });

    it('ce que la machine dit avoir raté, une réponse illisible et un canal coupé sont des échecs', async () => {
        const gone = machine(async (o) => {
            await o.request.onMessage(streamMessage.end({ error: 'source de logs inconnue : docker:4f2a' }), true);
        });
        await assert.rejects(
            gone.logs.query(DEVICE, { sourceId: 'docker:4f2a' }),
            (e) => e instanceof DeviceError && /inconnue/.test(e.message)
        );

        const garbled = machine((o) => reply(o, [{ ts: 'hier', level: 'grave', message: 3 }]));
        await assert.rejects(garbled.logs.query(DEVICE, { sourceId: 'journald' }), /illisible/);

        const notSources = machine((o) => reply(o, LINES));
        await assert.rejects(notSources.logs.sources(DEVICE), /illisible/);

        // Des pièces sont arrivées, jamais la fin : ce qui manque ne se devine pas.
        const cut = machine(async (o) => {
            await o.request.onMessage(streamMessage.piece(utf8('[{"ts":1,')), false);
            o.request.onClose(null);
        });
        await assert.rejects(cut.logs.query(DEVICE, { sourceId: 'journald' }), /coupée avant sa fin/);
    });

    it('abandonner une lecture ferme son canal, ce qui l’arrête sur la machine', async () => {
        const controller = new AbortController();
        const { logs, opened } = machine(async (o) => {
            await o.request.onMessage(streamMessage.piece(utf8('[')), false);
            controller.abort();
        });
        await assert.rejects(
            logs.query(DEVICE, { sourceId: 'journald' }, { signal: controller.signal }),
            /interrompue/
        );
        assert.equal(opened[0].closed, true);

        const already = new AbortController();
        already.abort();
        const never = machine(() => assert.fail('aucun canal ne s’ouvre'));
        await assert.rejects(never.logs.sources(DEVICE, { signal: already.signal }), /interrompue/);
        assert.equal(never.opened.length, 0);
    });
});

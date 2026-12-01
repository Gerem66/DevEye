import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { WebSocket } from '@fastify/websocket';
import { CHANNEL_WINDOW, streamMessage, terminalMessage } from '@deveye/types';
import { fromBase64, toBase64 } from '@deveye/types/crypto';
import fc from 'fast-check';

import { accessEpochNow } from '@/features/_access';

import { MonitorHub } from './hub';

/**
 * Un canal a deux bouts que le serveur ne tient pas : le navigateur d'un
 * membre et l'agent de sa machine. Quoi que l'un ou l'autre envoie, et dans
 * n'importe quel ordre, le hub ne relaie qu'à celui qui a ouvert le canal, et
 * jamais plus que ce que l'autre bout a accordé.
 */

const DEVICE = 'dev-1';
const WORKSPACE = 1;
const CHANNELS = ['7f1c9e5a-0000-4000-8000-000000000001', '7f1c9e5a-0000-4000-8000-000000000002'];
const SEALED = 'c2NlbGzDqSBwb3VyIGxlIHRlc3Q=';

interface Sent {
    command: string;
    channelId: string;
    seq?: number;
    credits?: number;
}

/** Tout ce que le hub envoie pendant un tirage, dans l'ordre, avec son destinataire. */
type Journal = (Sent & { to: unknown })[];

/** Une socket dont on relit ce qu'elle reçoit, navigateur ou agent. */
function fakeSocket(journal: Journal = []): { socket: WebSocket; got: Sent[] } {
    const got: Sent[] = [];
    const socket = {
        send(frame: string) {
            const parsed = JSON.parse(frame) as { command: string; payload: Record<string, unknown> };
            const body = (parsed.payload.data ?? parsed.payload) as Omit<Sent, 'command'>;
            const sent = { command: parsed.command, channelId: body.channelId, seq: body.seq, credits: body.credits };
            got.push(sent);
            journal.push({ ...sent, to: socket });
        },
        close: () => undefined,
        on: () => undefined,
        ping: () => undefined,
        terminate: () => undefined,
        bufferedAmount: 0
    } as unknown as WebSocket;
    return { socket, got };
}

type Browser = 'owner' | 'other';
type Session = 'agent' | 'stranger';
type Step =
    | { by: 'owner'; does: 'open'; channel: number }
    | { by: Session; does: 'accept' | 'closed'; channel: number }
    | { by: Browser; does: 'close'; channel: number }
    /** Des trames d'affilée : assez pour dépasser une fenêtre. */
    | { by: Browser | Session; does: 'burst'; channel: number; count: number }
    | { by: Browser | Session; does: 'credit'; channel: number; credits: number };

const channel = fc.nat({ max: CHANNELS.length - 1 });
const credits = fc.integer({ min: 1, max: CHANNEL_WINDOW });
const browser = fc.constantFrom<Browser>('owner', 'owner', 'owner', 'other');
const session = fc.constantFrom<Session>('agent', 'agent', 'agent', 'stranger');
const end = fc.oneof(browser, session);
const step: fc.Arbitrary<Step> = fc.oneof(
    {
        weight: 2,
        arbitrary: fc.record({ by: fc.constant('owner' as const), does: fc.constant('open' as const), channel })
    },
    { weight: 3, arbitrary: fc.record({ by: session, does: fc.constant('accept' as const), channel }) },
    {
        weight: 10,
        arbitrary: fc.record({
            by: end,
            does: fc.constant('burst' as const),
            channel,
            count: fc.integer({ min: 1, max: CHANNEL_WINDOW + 16 })
        })
    },
    {
        weight: 5,
        arbitrary: fc.record({
            by: end,
            does: fc.constant('credit' as const),
            channel,
            credits
        })
    },
    { weight: 1, arbitrary: fc.record({ by: browser, does: fc.constant('close' as const), channel }) },
    { weight: 1, arbitrary: fc.record({ by: session, does: fc.constant('closed' as const), channel }) }
);

describe('AgentChannels', () => {
    it('ne relaie qu’à qui a ouvert le canal, et jamais plus que ce que l’autre bout a accordé', () => {
        fc.assert(
            fc.property(fc.array(step, { maxLength: 200, size: 'max' }), (steps) => {
                const hub = new MonitorHub();
                const journal: Journal = [];
                const agent = fakeSocket(journal);
                // Une ancienne session de la même machine, que le hub ne tient plus.
                const stranger = fakeSocket();
                hub.agentOnline(DEVICE, agent.socket);
                const owner = fakeSocket(journal);
                const other = fakeSocket();
                const terminal = { read: true, write: false, admin: false, access: new Map(), itemExtras: new Map() };
                for (const browser of [owner, other]) {
                    hub.rememberGrants(
                        browser.socket,
                        WORKSPACE,
                        { devices: { ...terminal, extras: new Set(['terminal']) }, cloudSync: false },
                        accessEpochNow()
                    );
                }
                const sockets = { owner, other, agent, stranger };
                // Qui a émis chaque trame : le rang, unique sur tout le tirage, la désigne.
                const sentBy: Step['by'][] = [];
                let seq = 0;
                for (const s of steps) {
                    const channelId = CHANNELS[s.channel];
                    const from = sockets[s.by].socket;
                    const fromBrowser = s.by === 'owner' || s.by === 'other';
                    if (s.does === 'open') {
                        try {
                            hub.channels
                                .open(owner.socket, {
                                    deviceId: DEVICE,
                                    workspaceId: WORKSPACE,
                                    audience: { kind: 'extra', key: 'terminal' },
                                    command: 'term.open',
                                    payload: { channelId, cols: 80, rows: 24, opening: 'A'.repeat(64) }
                                })
                                .catch(() => undefined);
                        } catch {
                            /* identifiant déjà pris : rien n'est parti */
                        }
                    } else if (s.does === 'accept') {
                        hub.channels.accepted(DEVICE, from, { deviceId: DEVICE, channelId, answer: 'B'.repeat(64) });
                    } else if (s.does === 'closed') {
                        hub.channels.closed(DEVICE, from, { deviceId: DEVICE, channelId });
                    } else if (s.does === 'close') {
                        hub.channels.close(from, { channelId });
                    } else if (s.does === 'credit' && fromBrowser) {
                        hub.channels.credit(from, { channelId, credits: s.credits });
                    } else if (s.does === 'credit') {
                        hub.channels.agentCredit(DEVICE, from, { deviceId: DEVICE, channelId, credits: s.credits });
                    } else if (s.does === 'burst') {
                        for (let n = 0; n < s.count; n++) {
                            sentBy.push(s.by);
                            const frame = { channelId, seq: seq++, last: false, sealed: SEALED };
                            if (fromBrowser) hub.channels.data(from, frame);
                            else hub.channels.agentData(DEVICE, from, { deviceId: DEVICE, ...frame });
                        }
                    }
                }

                assert.deepEqual(other.got, [], 'une autre socket ne reçoit rien d’un canal');
                assert.deepEqual(stranger.got, [], 'une session remplacée ne reçoit rien');
                for (const channelId of CHANNELS) {
                    // Chaque ouverture repart d'une fenêtre : les comptes se font d'une ouverture à la suivante.
                    let count = { toAgent: 0, toBrowser: 0, fromAgent: 0, fromBrowser: 0, told: false };
                    for (const sent of journal.filter((f) => f.channelId === channelId)) {
                        const forAgent = sent.to === agent.socket;
                        if (sent.command === 'term.open') {
                            count = { toAgent: 0, toBrowser: 0, fromAgent: 0, fromBrowser: 0, told: false };
                        } else if (sent.command === 'chan.data') {
                            if (forAgent) count.toAgent += 1;
                            else count.toBrowser += 1;
                            assert.equal(
                                sentBy[sent.seq ?? -1],
                                forAgent ? 'owner' : 'agent',
                                'une trame d’un autre bout'
                            );
                        } else if (sent.command === 'chan.credit' && forAgent) count.fromBrowser += sent.credits ?? 0;
                        else if (sent.command === 'chan.credit') count.fromAgent += sent.credits ?? 0;
                        if (!forAgent && sent.command !== 'term.open') {
                            assert.ok(!count.told, 'une trame après la fin dite au navigateur');
                            count.told = sent.command === 'chan.closed';
                        }
                        assert.ok(
                            count.toAgent <= CHANNEL_WINDOW + count.fromAgent,
                            'le navigateur a dépassé ses crédits'
                        );
                        assert.ok(
                            count.toBrowser <= CHANNEL_WINDOW + count.fromBrowser,
                            'l’agent a dépassé ses crédits'
                        );
                        // Personne ne rend plus de crédits qu'il n'a reçu de trames.
                        assert.ok(count.fromAgent <= count.toAgent, 'l’agent a rendu trop de crédits');
                        assert.ok(count.fromBrowser <= count.toBrowser, 'le navigateur a rendu trop de crédits');
                    }
                }
            })
        );
    });

    it('la machine ne fait pas garder au serveur plus d’une fenêtre de trames', () => {
        fc.assert(
            fc.property(
                fc.array(fc.oneof({ weight: 8, arbitrary: fc.constant(null) }, credits), {
                    maxLength: 300,
                    size: 'max'
                }),
                (script) => {
                    const hub = new MonitorHub();
                    const agent = fakeSocket();
                    hub.agentOnline(DEVICE, agent.socket);
                    const owner = fakeSocket();
                    hub.rememberGrants(
                        owner.socket,
                        WORKSPACE,
                        {
                            devices: {
                                read: true,
                                write: false,
                                admin: false,
                                extras: new Set(['terminal']),
                                access: new Map(),
                                itemExtras: new Map()
                            },
                            cloudSync: false
                        },
                        accessEpochNow()
                    );
                    const channelId = CHANNELS[0];
                    hub.channels
                        .open(owner.socket, {
                            deviceId: DEVICE,
                            workspaceId: WORKSPACE,
                            audience: { kind: 'extra', key: 'terminal' },
                            command: 'term.open',
                            payload: { channelId, cols: 80, rows: 24, opening: 'A'.repeat(64) }
                        })
                        .catch(() => undefined);
                    hub.channels.accepted(DEVICE, agent.socket, {
                        deviceId: DEVICE,
                        channelId,
                        answer: 'B'.repeat(64)
                    });

                    // `null` : la machine envoie une trame ; un nombre : le navigateur rend ce crédit.
                    let relayed = 0;
                    let granted = 0;
                    let seq = 0;
                    for (const grant of script) {
                        if (grant === null) {
                            const frame = { deviceId: DEVICE, channelId, seq: seq++, last: false, sealed: SEALED };
                            hub.channels.agentData(DEVICE, agent.socket, frame);
                        } else hub.channels.credit(owner.socket, { channelId, credits: grant });
                        relayed = owner.got.filter((f) => f.command === 'chan.data').length;
                        granted = agent.got
                            .filter((f) => f.command === 'chan.credit')
                            .reduce((n, f) => n + (f.credits ?? 0), 0);
                        assert.ok(relayed <= CHANNEL_WINDOW + granted);
                        // Les crédits relayés ne dépassent jamais ce que le navigateur a reçu.
                        assert.ok(granted <= relayed);
                    }
                }
            )
        );
    });
});

describe('ce qu’un terminal lit de l’autre bout', () => {
    it('des octets quelconques sont lus ou ignorés, sans lever', () => {
        fc.assert(
            fc.property(fc.uint8Array({ maxLength: 64 }), (bytes) => {
                const request = terminalMessage.readRequest(bytes);
                if (request?.kind === 'input') assert.deepEqual(terminalMessage.input(request.bytes), bytes);
                if (request?.kind === 'resize') {
                    assert.deepEqual(terminalMessage.resize(request.cols, request.rows), bytes);
                }
                const event = terminalMessage.readEvent(bytes);
                if (event?.kind === 'output') assert.deepEqual(terminalMessage.output(event.bytes), bytes);
                if (event?.kind === 'exit') assert.equal(typeof event.exit, 'object');
            })
        );
    });

    it('ce qu’un bout écrit, l’autre le relit tel quel', () => {
        fc.assert(
            fc.property(
                fc.uint8Array({ maxLength: 300 }),
                fc.nat({ max: 65_535 }),
                fc.nat({ max: 65_535 }),
                (bytes, cols, rows) => {
                    assert.deepEqual(terminalMessage.readRequest(terminalMessage.input(bytes)), {
                        kind: 'input',
                        bytes
                    });
                    assert.deepEqual(terminalMessage.readEvent(terminalMessage.output(bytes)), {
                        kind: 'output',
                        bytes
                    });
                    assert.deepEqual(terminalMessage.readRequest(terminalMessage.resize(cols, rows)), {
                        kind: 'resize',
                        cols,
                        rows
                    });
                }
            )
        );
    });

    it('un transfert lit ses pièces et sa fin, et rien d’autre', () => {
        fc.assert(
            fc.property(fc.uint8Array({ maxLength: 64 }), (bytes) => {
                const message = streamMessage.read(bytes);
                if (message?.kind === 'piece') assert.deepEqual(streamMessage.piece(message.bytes), bytes);
                if (message?.kind === 'end') assert.equal(typeof message.end, 'object');
            })
        );
        fc.assert(
            fc.property(fc.uint8Array({ maxLength: 300 }), fc.option(fc.string({ maxLength: 500 })), (bytes, error) => {
                assert.deepEqual(streamMessage.read(streamMessage.piece(bytes)), { kind: 'piece', bytes });
                const end = error === null ? {} : { error };
                assert.deepEqual(streamMessage.read(streamMessage.end(end)), { kind: 'end', end });
            })
        );
    });

    it('un base64 est lu dans sa seule écriture, ou refusé', () => {
        fc.assert(
            fc.property(fc.oneof(fc.string({ maxLength: 40 }), fc.base64String({ maxLength: 40 })), (text) => {
                const bytes = fromBase64(text);
                if (bytes !== null) assert.equal(toBase64(bytes), text);
            })
        );
        fc.assert(
            fc.property(fc.uint8Array({ maxLength: 200 }), (bytes) => {
                assert.deepEqual(fromBase64(toBase64(bytes)), bytes);
            })
        );
    });
});

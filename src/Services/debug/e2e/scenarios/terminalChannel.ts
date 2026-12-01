import { randomBytes, randomUUID } from 'node:crypto';
import {
    AGENT_REPORT,
    AGENT_TERM_CHANNEL_PROBE,
    AGENT_TERM_OPEN,
    CHAN_ACCEPT,
    CHAN_CLOSE,
    CHAN_CLOSED,
    CHAN_CREDIT,
    CHAN_DATA,
    CHANNEL_WINDOW,
    terminalClearFields,
    terminalMessage,
    type AgentTermOpenPayload,
    type ChanClosed,
    type ChanData
} from '@deveye/types';
import {
    answerChannel,
    channelClear,
    channelPrologue,
    fromBase64,
    openChannel,
    toBase64,
    utf8,
    type Bytes,
    type Channel
} from '@deveye/types/crypto';

import { totpCode } from '@/Services/Totp';
import type { TestAgent } from '../client';
import { deviceAuthKey, deviceCrypto } from '../device';
import { check, expectRefusal, type E2eContext, type E2eScenario } from '../scenario';

/**
 * Un terminal de bout en bout, sans agent compilé ni navigateur : une page
 * ouvre un canal chiffré vers une machine jouée par le code que l'agent suit
 * lui aussi, à travers tout le serveur. Il signe l'ordre d'ouverture, relaie
 * des trames qu'il ne lit pas, ne les accepte que de la page qui a ouvert, et
 * ferme le canal de qui dépasse ses crédits.
 */

interface Machine {
    deviceId: string;
    token: string;
    /** La clé privée de la machine : elle ne quitte jamais l'agent d'essai. */
    secret: Uint8Array;
    publicKey: string;
    agent: TestAgent;
}

interface Session {
    channelId: string;
    /** Le bout de la page, puis celui de la machine. */
    page: Channel;
    machine: Channel;
}

const machineOf = (ctx: E2eContext): Machine => ctx.state.get('machine') as Machine;
const sessionOf = (ctx: E2eContext): Session => ctx.state.get('session') as Session;

const SIZE = { cols: 120, rows: 40 };
const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);
const bytesOf = (base64: string): Bytes => fromBase64(base64) ?? new Uint8Array(0);

function report(probes: string[]): unknown {
    return {
        collectedAt: Date.now(),
        os: { name: 'Linux', version: 'essai', arch: 'x86_64', cores: 2 },
        security: { firewall: null, diskEncryption: null, sip: null, pendingUpdates: null },
        agent: { privileged: false, user: 'essai', probes }
    };
}

/** Le rapport de la machine, rangé par le serveur quand l'accusé revient. */
async function sendReport(machine: Machine, probes: string[]): Promise<void> {
    machine.agent.send(AGENT_REPORT, { deviceId: machine.deviceId, report: report(probes) });
    await machine.agent.next('agent.ack');
}

/** Ouvre un terminal depuis la page d'`account`, la machine d'essai répondant à l'ordre. */
async function openTerminal(ctx: E2eContext, user?: string): Promise<Session & { order: AgentTermOpenPayload }> {
    const machine = machineOf(ctx);
    const channelId = randomUUID();
    const prologue = channelPrologue({
        deviceId: machine.deviceId,
        channelId,
        kind: AGENT_TERM_OPEN,
        clear: channelClear(terminalClearFields({ ...SIZE, user }))
    });
    const opening = await openChannel(deviceCrypto, {
        deviceKey: bytesOf(machine.publicKey),
        prologue
    });
    const answered = ctx.accounts[0].client.send<{ answer: string }>('agent.termOpen', {
        deviceId: machine.deviceId,
        channelId,
        ...SIZE,
        user,
        opening: toBase64(opening.message)
    });
    const { payload: order, signed } = await machine.agent.next<AgentTermOpenPayload>(AGENT_TERM_OPEN);
    check(signed, 'L’ordre d’ouverture du terminal est arrivé sans signature');
    // La machine lie la poignée de main aux champs qu'ELLE a reçus, pas à ceux de la page.
    const answering = await answerChannel(deviceCrypto, {
        deviceSecret: machine.secret,
        prologue: channelPrologue({
            deviceId: machine.deviceId,
            channelId: order.channelId,
            kind: AGENT_TERM_OPEN,
            clear: channelClear(terminalClearFields(order))
        }),
        message: bytesOf(order.opening)
    });
    const accepted = await answering.accept();
    machine.agent.send(CHAN_ACCEPT, {
        deviceId: machine.deviceId,
        channelId: order.channelId,
        answer: toBase64(accepted.message)
    });
    const { answer } = await answered;
    const finished = await opening.finish(bytesOf(answer));
    return { channelId, page: finished.channel, machine: accepted.channel, order };
}

async function sealed(end: Channel, channelId: string, plain: Uint8Array): Promise<ChanData> {
    const frame = await end.seal(plain);
    return { channelId, seq: frame.seq, last: frame.last, sealed: toBase64(frame.sealed) };
}

const opened = (end: Channel, frame: ChanData): Promise<Uint8Array> =>
    end.open({ seq: frame.seq, last: frame.last, sealed: bytesOf(frame.sealed) });

/** La prochaine trame poussée à la page d'`account` sous cette commande, pour ce canal. */
function nextPush<T extends { channelId: string }>(ctx: E2eContext, command: string, channelId: string): Promise<T> {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            off();
            reject(new Error(`Aucune trame ${command} poussée à la page`));
        }, 10_000);
        const off = ctx.accounts[0].client.onPush((pushed, data) => {
            if (pushed !== command || (data as T).channelId !== channelId) return;
            clearTimeout(timer);
            off();
            resolve(data as T);
        });
    });
}

export const terminalChannel: E2eScenario = {
    id: 'core.terminalChannel',
    label: 'Un terminal sur un canal chiffré',
    sourceLabel: 'DevEye',
    accounts: 2,
    steps: [
        {
            label: 'Relier une machine, et pouvoir la piloter',
            run: async (ctx) => {
                const [owner] = ctx.accounts;
                const code = `ESSAI-${randomBytes(6).toString('hex').toUpperCase()}`;
                check(
                    await ctx.deps.db.debug.plantTestLinkCode(owner.userId, owner.workspaceId, code),
                    'Le code de liaison d’essai n’a pas été posé'
                );
                const pair = await deviceCrypto.x25519KeyPair();
                const publicKey = toBase64(pair.publicKey);
                const enrolled = await ctx
                    .newClient()
                    .api<{ deviceId: string; deviceToken: string }>('/api/agent/enroll', {
                        code,
                        name: 'Machine d’essai',
                        fingerprint: randomBytes(16).toString('hex'),
                        platform: 'linux',
                        deviceKey: publicKey
                    });
                const agent = await ctx
                    .newClient()
                    .agent(enrolled.deviceToken, { agentVersion: '0.0.0-essai', deviceKey: publicKey });
                ctx.state.set('machine', {
                    deviceId: enrolled.deviceId,
                    token: enrolled.deviceToken,
                    secret: pair.privateKey,
                    publicKey,
                    agent
                } satisfies Machine);

                // Piloter une machine demande la double authentification et un code récent.
                const { setup } = await owner.client.send<{ setup: { secret: string; backupCodes: string[] } }>(
                    'twofa.setup',
                    { proof: { authKey: await deviceAuthKey(owner.client, owner.password) } }
                );
                await owner.client.send('twofa.enable', { code: totpCode(setup.secret) });
                await owner.client.send('stepup.confirm', { code: setup.backupCodes[0] });
            }
        },
        {
            label: 'Un agent qui ne connaît pas le canal : l’ouverture est refusée avant tout ordre',
            run: async (ctx) => {
                const machine = machineOf(ctx);
                await sendReport(machine, []);
                await expectRefusal(
                    ctx.accounts[0].client.send('agent.termOpen', {
                        deviceId: machine.deviceId,
                        channelId: randomUUID(),
                        ...SIZE,
                        opening: toBase64(new Uint8Array(48))
                    }),
                    'conflict'
                );
                check(machine.agent.waiting(AGENT_TERM_OPEN) === 0, 'Un ordre est parti vers un agent trop ancien');
                await sendReport(machine, [AGENT_TERM_CHANNEL_PROBE]);
            }
        },
        {
            label: 'Ouvrir : l’ordre arrive signé, avec les champs de la page, et la machine répond de sa clé',
            run: async (ctx) => {
                const session = await openTerminal(ctx, 'deploy');
                check(
                    session.order.cols === SIZE.cols &&
                        session.order.rows === SIZE.rows &&
                        session.order.user === 'deploy',
                    'L’ordre ne porte pas la taille et le compte demandés'
                );
                ctx.state.set('session', session);
            }
        },
        {
            label: 'Ce qui se tape et ce qui revient passe scellé, dans l’ordre',
            run: async (ctx) => {
                const { channelId, page, machine: device } = sessionOf(ctx);
                const { agent, deviceId } = machineOf(ctx);
                const secret = 'un mot de passe sudo\n';
                const typed = await sealed(page, channelId, terminalMessage.input(utf8(secret)));
                check(!text(bytesOf(typed.sealed)).includes('sudo'), 'La trame postée se lit en clair');
                ctx.accounts[0].client.post(CHAN_DATA, typed);
                ctx.accounts[0].client.post(CHAN_DATA, await sealed(page, channelId, terminalMessage.resize(80, 24)));

                const first = terminalMessage.readRequest(
                    await opened(device, (await agent.next<ChanData>(CHAN_DATA)).payload)
                );
                check(
                    first?.kind === 'input' && text(first.bytes) === secret,
                    'La machine n’a pas lu ce qui a été tapé'
                );
                const second = terminalMessage.readRequest(
                    await opened(device, (await agent.next<ChanData>(CHAN_DATA)).payload)
                );
                check(
                    second?.kind === 'resize' && second.cols === 80,
                    'Le redimensionnement n’est pas arrivé en second'
                );

                const pushed = nextPush<ChanData>(ctx, CHAN_DATA, channelId);
                const written = await sealed(device, channelId, terminalMessage.output(utf8('root@essai:~# ')));
                agent.send(CHAN_DATA, { deviceId, ...written });
                const event = terminalMessage.readEvent(await opened(page, await pushed));
                check(
                    event?.kind === 'output' && text(event.bytes) === 'root@essai:~# ',
                    'La page n’a pas lu la sortie'
                );
            }
        },
        {
            label: 'Un autre compte ne peut ni écrire dans le canal, ni le fermer',
            run: async (ctx) => {
                const [owner, stranger] = ctx.accounts;
                const { channelId, page, machine: device } = sessionOf(ctx);
                const { agent } = machineOf(ctx);
                stranger.client.post(CHAN_DATA, {
                    channelId,
                    seq: 2,
                    last: false,
                    sealed: toBase64(new Uint8Array(32))
                });
                stranger.client.post(CHAN_CLOSE, { channelId });
                stranger.client.post(CHAN_CREDIT, { channelId, credits: 1 });
                // Une commande de plus sur la socket de l'intrus : ses trames ont été traitées avant elle.
                await stranger.client.send('twofa.status', {});
                owner.client.post(CHAN_DATA, await sealed(page, channelId, terminalMessage.input(utf8('whoami\n'))));
                const next = terminalMessage.readRequest(
                    await opened(device, (await agent.next<ChanData>(CHAN_DATA)).payload)
                );
                check(
                    next?.kind === 'input' && text(next.bytes) === 'whoami\n',
                    'Une trame d’un autre compte a atteint la machine'
                );
                check(agent.waiting(CHAN_CLOSE) === 0, 'Un autre compte a fermé le canal');
                await expectRefusal(
                    stranger.client.send('agent.termOpen', {
                        deviceId: machineOf(ctx).deviceId,
                        channelId: randomUUID(),
                        ...SIZE,
                        opening: toBase64(new Uint8Array(48))
                    }),
                    'not_found'
                );
            }
        },
        {
            label: 'Une machine qui envoie plus que ses crédits voit son canal fermé',
            run: async (ctx) => {
                const { channelId, machine: device } = sessionOf(ctx);
                const { agent, deviceId } = machineOf(ctx);
                const closed = nextPush<ChanClosed>(ctx, CHAN_CLOSED, channelId);
                // Une trame est déjà partie : la fenêtre en laisse passer trente et une autres.
                for (let n = 0; n < CHANNEL_WINDOW; n++) {
                    agent.send(CHAN_DATA, {
                        deviceId,
                        ...(await sealed(device, channelId, terminalMessage.output(utf8('x'))))
                    });
                }
                const end = await closed;
                check(
                    typeof end.error === 'string' && end.error.length > 0,
                    'La page n’a pas su pourquoi le canal a fermé'
                );
                await agent.next(CHAN_CLOSE);
            }
        },
        {
            label: 'La page qui se ferme emporte son terminal',
            run: async (ctx) => {
                const [owner] = ctx.accounts;
                const { agent } = machineOf(ctx);
                const session = await openTerminal(ctx);
                check(session.order.user === undefined, 'Un compte est apparu dans l’ordre');
                owner.client.close();
                const { payload } = await agent.next<{ channelId: string }>(CHAN_CLOSE);
                check(payload.channelId === session.channelId, 'La machine n’a pas été prévenue de la fermeture');
                agent.close();
            }
        }
    ]
};

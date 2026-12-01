import { randomUUID } from 'node:crypto';
import {
    AGENT_TERM_CHANNEL_PROBE,
    AGENT_TERM_OPEN,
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
import { toBase64, utf8 } from '@deveye/types/crypto';

import { check, expectRefusal, type E2eContext, type E2eScenario } from '../scenario';
import {
    bytesOf,
    linkMachine,
    machineOf,
    nextPush,
    opened,
    openChannelTo,
    sealed,
    sendReport,
    text,
    type OpenedChannel
} from './machine';

/**
 * Un terminal de bout en bout, sans agent compilé ni navigateur : une page
 * ouvre un canal chiffré vers une machine d'essai, à travers tout le serveur.
 * Il signe l'ordre d'ouverture, relaie des trames qu'il ne lit pas, ne les
 * accepte que de la page qui a ouvert, et ferme le canal de qui dépasse ses
 * crédits.
 */

type Session = OpenedChannel<AgentTermOpenPayload>;

const sessionOf = (ctx: E2eContext): Session => ctx.state.get('session') as Session;

const SIZE = { cols: 120, rows: 40 };

/** Ouvre un terminal depuis la page du premier compte, la machine d'essai répondant à l'ordre. */
const openTerminal = (ctx: E2eContext, user?: string): Promise<Session> =>
    openChannelTo<AgentTermOpenPayload>(ctx, {
        command: 'agent.termOpen',
        input: { ...SIZE, user },
        fields: terminalClearFields({ ...SIZE, user }),
        order: AGENT_TERM_OPEN,
        clear: terminalClearFields
    });

export const terminalChannel: E2eScenario = {
    id: 'core.terminalChannel',
    label: 'Un terminal sur un canal chiffré',
    sourceLabel: 'DevEye',
    accounts: 2,
    steps: [
        {
            label: 'Relier une machine, et pouvoir la piloter',
            run: linkMachine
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

import { randomUUID } from 'node:crypto';
import {
    AGENT_LOG_QUERY,
    AGENT_LOG_SOURCES,
    AGENT_LOGS_CHANNEL_PROBE,
    CHAN_CLOSE,
    CHAN_DATA,
    streamMessage,
    type AgentLogQueryPayload,
    type ChanData
} from '@deveye/types';
import { toBase64, utf8 } from '@deveye/types/crypto';

import { check, expectRefusal, type E2eContext, type E2eScenario } from '../scenario';
import { linkMachine, machineOf, nextPush, opened, openChannelTo, sealed, sendReport, text } from './machine';

/**
 * Les journaux d'une machine de bout en bout, sans agent compilé ni
 * navigateur : chaque demande ouvre son canal chiffré vers une machine
 * d'essai, à travers tout le serveur. Il signe l'ordre et n'y lit rien : la
 * source, le filtre, la fenêtre et les lignes passent scellés.
 */

const QUERY = {
    sourceId: 'docker:coffre-fort',
    filter: { search: 'mot de passe refusé', levelMin: 'warning' },
    limit: 500,
    offset: 0,
    anchor: 'newest'
};

/** Ouvre le canal d'une demande de journal, la machine d'essai répondant. */
const openLogOrder = (ctx: E2eContext, command: string, order: string, payload?: Uint8Array) =>
    openChannelTo<AgentLogQueryPayload>(ctx, { command, input: {}, fields: [], payload, order, clear: () => [] });

/** Les lectures de journaux que le journal d'audit garde pour ce compte. */
const auditedReads = async (ctx: E2eContext): Promise<number> =>
    (await ctx.deps.db.logs.query({ uid: ctx.accounts[0].userId, action: 'agent.logQuery' }, { limit: 1, offset: 0 }))
        .total;

export const logsChannel: E2eScenario = {
    id: 'core.logsChannel',
    label: 'Les journaux d’une machine sur un canal chiffré',
    sourceLabel: 'DevEye',
    accounts: 2,
    steps: [
        { label: 'Relier une machine, et pouvoir la piloter', run: linkMachine },
        {
            label: 'Un agent qui ne connaît pas ce canal : refusé avant tout ordre',
            run: async (ctx) => {
                const machine = machineOf(ctx);
                await sendReport(machine, []);
                for (const command of ['agent.logSources', 'agent.logQuery']) {
                    await expectRefusal(
                        ctx.accounts[0].client.send(command, {
                            deviceId: machine.deviceId,
                            channelId: randomUUID(),
                            opening: toBase64(new Uint8Array(48))
                        }),
                        'conflict'
                    );
                }
                check(
                    machine.agent.waiting(AGENT_LOG_SOURCES) + machine.agent.waiting(AGENT_LOG_QUERY) === 0,
                    'Un ordre est parti vers un agent trop ancien'
                );
                await sendReport(machine, [AGENT_LOGS_CHANNEL_PROBE]);
            }
        },
        {
            label: 'Les sources : l’ordre arrive signé et nu, la liste revient scellée',
            run: async (ctx) => {
                const { agent, deviceId } = machineOf(ctx);
                const { channelId, page, machine, order, sealedRequest } = await openLogOrder(
                    ctx,
                    'agent.logSources',
                    AGENT_LOG_SOURCES
                );
                check(
                    Object.keys(order).sort().join() === 'channelId,opening',
                    'L’ordre porte autre chose que son canal'
                );
                check(sealedRequest.length === 0, 'L’inventaire des sources scelle une demande');

                const sources = JSON.stringify([{ id: QUERY.sourceId, kind: 'docker', label: 'coffre-fort' }]);
                const piece = nextPush<ChanData>(ctx, CHAN_DATA, channelId);
                agent.send(CHAN_DATA, {
                    deviceId,
                    ...(await sealed(machine, channelId, streamMessage.piece(utf8(sources))))
                });
                const first = await piece;
                check(!text(utf8(first.sealed)).includes('coffre'), 'La liste relayée se lit en clair');
                const end = nextPush<ChanData>(ctx, CHAN_DATA, channelId);
                agent.send(CHAN_DATA, { deviceId, ...(await sealed(machine, channelId, streamMessage.end(), true)) });
                const last = await end;

                const message = streamMessage.read(await opened(page, first));
                check(
                    message?.kind === 'piece' && text(message.bytes) === sources,
                    'La liste relue n’est pas celle que la machine a envoyée'
                );
                const closing = streamMessage.read(await opened(page, last));
                check(
                    last.last && closing?.kind === 'end' && !closing.end.error,
                    'La fin de la liste n’est pas arrivée'
                );
                check((await auditedReads(ctx)) === 0, 'L’inventaire des sources s’est noté comme une lecture');
            }
        },
        {
            label: 'Une requête : la source, le filtre et les lignes voyagent scellés',
            run: async (ctx) => {
                const { agent, deviceId } = machineOf(ctx);
                const { channelId, page, machine, order, sealedRequest } = await openLogOrder(
                    ctx,
                    'agent.logQuery',
                    AGENT_LOG_QUERY,
                    utf8(JSON.stringify(QUERY))
                );
                check(
                    Object.keys(order).sort().join() === 'channelId,opening',
                    'L’ordre porte autre chose que son canal'
                );
                check(
                    !JSON.stringify(order).includes('coffre') && !JSON.stringify(order).includes('refusé'),
                    'La source ou le filtre sont partis en clair dans l’ordre'
                );
                check(text(sealedRequest) === JSON.stringify(QUERY), 'La machine n’a pas lu la requête de la page');

                const lines = JSON.stringify([
                    { ts: 1_700_000_000_000, level: 'error', message: 'mot de passe refusé pour alice' }
                ]);
                const piece = nextPush<ChanData>(ctx, CHAN_DATA, channelId);
                agent.send(CHAN_DATA, {
                    deviceId,
                    ...(await sealed(machine, channelId, streamMessage.piece(utf8(lines))))
                });
                const first = await piece;
                check(!text(utf8(first.sealed)).includes('alice'), 'Les lignes relayées se lisent en clair');
                const message = streamMessage.read(await opened(page, first));
                check(
                    message?.kind === 'piece' && text(message.bytes) === lines,
                    'Les lignes relues ne sont pas celles que la machine a envoyées'
                );

                // Ce que la machine dit avoir raté revient scellé, dans la fin du flux.
                const end = nextPush<ChanData>(ctx, CHAN_DATA, channelId);
                agent.send(CHAN_DATA, {
                    deviceId,
                    ...(await sealed(machine, channelId, streamMessage.end({ error: 'source disparue' }), true))
                });
                const closing = streamMessage.read(await opened(page, await end));
                check(
                    closing?.kind === 'end' && closing.end.error === 'source disparue',
                    'L’échec dit par la machine n’est pas revenu à la page'
                );
            }
        },
        {
            label: 'Une lecture que la page abandonne s’arrête sur la machine',
            run: async (ctx) => {
                const [owner] = ctx.accounts;
                const { agent } = machineOf(ctx);
                const { channelId } = await openLogOrder(
                    ctx,
                    'agent.logQuery',
                    AGENT_LOG_QUERY,
                    utf8(JSON.stringify({ ...QUERY, offset: 500 }))
                );
                owner.client.post(CHAN_CLOSE, { channelId });
                const { payload } = await agent.next<{ channelId: string }>(CHAN_CLOSE);
                check(payload.channelId === channelId, 'La machine n’a pas appris l’abandon');
            }
        },
        {
            label: 'Deux pages d’une même session : une seule ligne au journal d’audit',
            run: async (ctx) => {
                // Le serveur ne distingue pas une page de la suivante : il note la lecture, pas chaque page.
                for (let waited = 0; (await auditedReads(ctx)) === 0 && waited < 50; waited++) {
                    await new Promise((resolve) => setTimeout(resolve, 100));
                }
                const total = await auditedReads(ctx);
                check(total === 1, `${total} ligne(s) d’audit pour deux pages lues`);
            }
        },
        {
            label: 'Un autre compte n’ouvre rien sur cette machine',
            run: async (ctx) => {
                const [, stranger] = ctx.accounts;
                const { agent, deviceId } = machineOf(ctx);
                for (const command of ['agent.logSources', 'agent.logQuery']) {
                    await expectRefusal(
                        stranger.client.send(command, {
                            deviceId,
                            channelId: randomUUID(),
                            opening: toBase64(new Uint8Array(48))
                        }),
                        'not_found'
                    );
                }
                check(
                    agent.waiting(AGENT_LOG_SOURCES) + agent.waiting(AGENT_LOG_QUERY) === 0,
                    'Un ordre est parti pour un autre compte'
                );
                agent.close();
            }
        }
    ]
};

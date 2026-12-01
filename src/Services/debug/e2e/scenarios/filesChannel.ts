import { randomUUID } from 'node:crypto';
import {
    AGENT_FILES_CHANNEL_PROBE,
    AGENT_FILES_DOWNLOAD,
    AGENT_FILES_LIST,
    AGENT_FILES_PUT,
    AGENT_FILES_SEARCH,
    CHAN_CLOSE,
    CHAN_DATA,
    fileClearFields,
    streamMessage,
    type AgentFilesListPayload,
    type ChanData
} from '@deveye/types';
import { toBase64, utf8 } from '@deveye/types/crypto';

import { check, expectRefusal, type E2eContext, type E2eScenario } from '../scenario';
import { linkMachine, machineOf, nextPush, opened, openChannelTo, sealed, sendReport, text } from './machine';

/**
 * Les fichiers d'une machine de bout en bout, sans agent compilé ni
 * navigateur : chaque geste ouvre son canal chiffré vers une machine d'essai,
 * à travers tout le serveur. Il signe l'ordre et y lit le chemin, rien
 * d'autre : la liste, le filtre d'une recherche et les octets d'un fichier
 * passent scellés.
 */

const FOLDER = '/srv/été 2026';

/** Ouvre le canal d'un ordre de fichier sur `path`, la machine d'essai répondant. */
const openFileOrder = (ctx: E2eContext, command: string, order: string, path: string, payload?: Uint8Array) =>
    openChannelTo<AgentFilesListPayload>(ctx, {
        command,
        input: { path },
        fields: fileClearFields({ path }),
        payload,
        order,
        clear: fileClearFields
    });

export const filesChannel: E2eScenario = {
    id: 'core.filesChannel',
    label: 'Les fichiers d’une machine sur un canal chiffré',
    sourceLabel: 'DevEye',
    accounts: 2,
    steps: [
        { label: 'Relier une machine, et pouvoir la piloter', run: linkMachine },
        {
            label: 'Un agent qui ne connaît pas ce canal : refusé avant tout ordre',
            run: async (ctx) => {
                const machine = machineOf(ctx);
                await sendReport(machine, []);
                await expectRefusal(
                    ctx.accounts[0].client.send('agent.filesList', {
                        deviceId: machine.deviceId,
                        channelId: randomUUID(),
                        path: FOLDER,
                        opening: toBase64(new Uint8Array(48))
                    }),
                    'conflict'
                );
                check(machine.agent.waiting(AGENT_FILES_LIST) === 0, 'Un ordre est parti vers un agent trop ancien');
                await sendReport(machine, [AGENT_FILES_CHANNEL_PROBE]);
            }
        },
        {
            label: 'Lister : l’ordre arrive signé avec le chemin, la liste revient scellée',
            run: async (ctx) => {
                const { agent, deviceId } = machineOf(ctx);
                const { channelId, page, machine, order } = await openFileOrder(
                    ctx,
                    'agent.filesList',
                    AGENT_FILES_LIST,
                    FOLDER
                );
                check(order.path === FOLDER, 'L’ordre ne porte pas le dossier demandé');
                const listing = JSON.stringify({
                    path: FOLDER,
                    parent: '/srv',
                    entries: [{ name: 'relevé confidentiel.pdf', kind: 'file', size: 4096, mtime: null, mode: null }]
                });
                const body = utf8(listing);
                const pushed = [nextPush<ChanData>(ctx, CHAN_DATA, channelId)];
                agent.send(CHAN_DATA, {
                    deviceId,
                    ...(await sealed(machine, channelId, streamMessage.piece(body.subarray(0, 20))))
                });
                const first = await pushed[0];
                check(!text(utf8(first.sealed)).includes('confidentiel'), 'La liste relayée se lit en clair');
                const rest = nextPush<ChanData>(ctx, CHAN_DATA, channelId);
                agent.send(CHAN_DATA, {
                    deviceId,
                    ...(await sealed(machine, channelId, streamMessage.piece(body.subarray(20))))
                });
                const second = await rest;
                const end = nextPush<ChanData>(ctx, CHAN_DATA, channelId);
                agent.send(CHAN_DATA, { deviceId, ...(await sealed(machine, channelId, streamMessage.end(), true)) });
                const last = await end;

                const read = [];
                for (const frame of [first, second]) {
                    const message = streamMessage.read(await opened(page, frame));
                    check(message?.kind === 'piece', 'Une pièce de la liste ne s’est pas relue');
                    read.push(text(message.bytes));
                }
                check(read.join('') === listing, 'La liste relue n’est pas celle que la machine a envoyée');
                const closing = streamMessage.read(await opened(page, last));
                check(
                    last.last && closing?.kind === 'end' && !closing.end.error,
                    'La fin de la liste n’est pas arrivée'
                );
            }
        },
        {
            label: 'Chercher : le filtre voyage scellé, le serveur ne voit que le dossier',
            run: async (ctx) => {
                const filter = { field: 'content', query: 'mot de passe du coffre' };
                const { order, sealedRequest } = await openFileOrder(
                    ctx,
                    'agent.filesSearch',
                    AGENT_FILES_SEARCH,
                    FOLDER,
                    utf8(JSON.stringify(filter))
                );
                check(order.path === FOLDER, 'L’ordre ne porte pas le dossier fouillé');
                check(
                    !JSON.stringify(order).includes('coffre') && !('filter' in order),
                    'Le filtre est parti en clair dans l’ordre'
                );
                check(text(sealedRequest) === JSON.stringify(filter), 'La machine n’a pas lu le filtre de la page');
            }
        },
        {
            label: 'Envoyer un fichier : ses pièces et sa fin passent scellées, la machine rend son verdict',
            run: async (ctx) => {
                const [owner] = ctx.accounts;
                const { agent, deviceId } = machineOf(ctx);
                const { channelId, page, machine } = await openFileOrder(
                    ctx,
                    'agent.filesPut',
                    AGENT_FILES_PUT,
                    `${FOLDER}/envoi.txt`
                );
                owner.client.post(CHAN_DATA, await sealed(page, channelId, streamMessage.piece(utf8('première '))));
                owner.client.post(CHAN_DATA, await sealed(page, channelId, streamMessage.piece(utf8('seconde'))));
                owner.client.post(CHAN_DATA, await sealed(page, channelId, streamMessage.end(), true));

                const received = [];
                for (let n = 0; n < 3; n++) {
                    const frame = (await agent.next<ChanData>(CHAN_DATA)).payload;
                    received.push({ last: frame.last, message: streamMessage.read(await opened(machine, frame)) });
                }
                const body = received.map((r) => (r.message?.kind === 'piece' ? text(r.message.bytes) : '')).join('');
                check(body === 'première seconde', 'La machine n’a pas reçu le fichier dans l’ordre');
                check(
                    received[2].last && received[2].message?.kind === 'end' && !received[0].last,
                    'La fin de l’envoi n’est pas sa dernière trame'
                );

                const verdict = nextPush<ChanData>(ctx, CHAN_DATA, channelId);
                agent.send(CHAN_DATA, {
                    deviceId,
                    ...(await sealed(machine, channelId, streamMessage.end({ error: 'No space left on device' }), true))
                });
                const end = streamMessage.read(await opened(page, await verdict));
                check(
                    end?.kind === 'end' && end.end.error === 'No space left on device',
                    'Le verdict de la machine n’est pas revenu à la page'
                );
            }
        },
        {
            label: 'Un téléchargement que la page abandonne s’arrête sur la machine',
            run: async (ctx) => {
                const [owner] = ctx.accounts;
                const { agent } = machineOf(ctx);
                const { channelId } = await openFileOrder(
                    ctx,
                    'agent.filesDownload',
                    AGENT_FILES_DOWNLOAD,
                    `${FOLDER}/gros.bin`
                );
                owner.client.post(CHAN_CLOSE, { channelId });
                const { payload } = await agent.next<{ channelId: string }>(CHAN_CLOSE);
                check(payload.channelId === channelId, 'La machine n’a pas appris l’abandon');
            }
        },
        {
            label: 'Un autre compte n’ouvre rien sur cette machine',
            run: async (ctx) => {
                const [, stranger] = ctx.accounts;
                const { agent, deviceId } = machineOf(ctx);
                for (const command of ['agent.filesList', 'agent.filesDownload', 'agent.filesPut']) {
                    await expectRefusal(
                        stranger.client.send(command, {
                            deviceId,
                            channelId: randomUUID(),
                            path: FOLDER,
                            opening: toBase64(new Uint8Array(48))
                        }),
                        'not_found'
                    );
                }
                check(
                    agent.waiting(AGENT_FILES_LIST) +
                        agent.waiting(AGENT_FILES_DOWNLOAD) +
                        agent.waiting(AGENT_FILES_PUT) ===
                        0,
                    'Un ordre est parti pour un autre compte'
                );
                agent.close();
            }
        }
    ]
};

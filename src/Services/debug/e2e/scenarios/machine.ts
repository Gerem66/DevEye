import { randomBytes, randomUUID } from 'node:crypto';
import { AGENT_REPORT, type ChanData } from '@deveye/types';
import {
    answerChannel,
    channelClear,
    channelPrologue,
    fromBase64,
    openChannel,
    toBase64,
    type Bytes,
    type Channel
} from '@deveye/types/crypto';

import { totpCode } from '@/Services/Totp';
import type { TestAgent } from '../client';
import { deviceAuthKey, deviceCrypto } from '../device';
import { check, type E2eContext } from '../scenario';

/**
 * Une machine d'essai pour les parcours qui ouvrent un canal chiffré : elle
 * est jouée par le code que l'agent suit lui aussi (`answerChannel`), sans
 * agent compilé. Sa clé privée ne quitte pas l'agent d'essai.
 */

export interface Machine {
    deviceId: string;
    token: string;
    secret: Uint8Array;
    publicKey: string;
    agent: TestAgent;
}

export const machineOf = (ctx: E2eContext): Machine => ctx.state.get('machine') as Machine;
export const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);
export const bytesOf = (base64: string): Bytes => fromBase64(base64) ?? new Uint8Array(0);

/**
 * Relie une machine au premier compte, connecte son agent d'essai, et donne à
 * ce compte de quoi la piloter : la double authentification et un code récent.
 */
export async function linkMachine(ctx: E2eContext): Promise<void> {
    const [owner] = ctx.accounts;
    const code = `ESSAI-${randomBytes(6).toString('hex').toUpperCase()}`;
    check(
        await ctx.deps.db.debug.plantTestLinkCode(owner.userId, owner.workspaceId, code),
        'Le code de liaison d’essai n’a pas été posé'
    );
    const pair = await deviceCrypto.x25519KeyPair();
    const publicKey = toBase64(pair.publicKey);
    const enrolled = await ctx.newClient().api<{ deviceId: string; deviceToken: string }>('/api/agent/enroll', {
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

    const { setup } = await owner.client.send<{ setup: { secret: string; backupCodes: string[] } }>('twofa.setup', {
        proof: { authKey: await deviceAuthKey(owner.client, owner.password) }
    });
    await owner.client.send('twofa.enable', { code: totpCode(setup.secret) });
    await owner.client.send('stepup.confirm', { code: setup.backupCodes[0] });
}

/** Le rapport de la machine, avec les sondes qu'elle annonce : rangé quand l'accusé revient. */
export async function sendReport(machine: Machine, probes: string[]): Promise<void> {
    const report = {
        collectedAt: Date.now(),
        os: { name: 'Linux', version: 'essai', arch: 'x86_64', cores: 2 },
        security: { firewall: null, diskEncryption: null, sip: null, pendingUpdates: null },
        agent: { privileged: false, user: 'essai', probes }
    };
    machine.agent.send(AGENT_REPORT, { deviceId: machine.deviceId, report });
    await machine.agent.next('agent.ack');
}

export interface OpenedChannel<Order> {
    channelId: string;
    /** Le bout de la page, puis celui de la machine. */
    page: Channel;
    machine: Channel;
    /** L'ordre tel que la machine l'a reçu, et ce que l'ouverture lui disait sous scellé. */
    order: Order;
    sealedRequest: Bytes;
}

/**
 * Ouvre un canal depuis la page du premier compte, la machine d'essai
 * répondant à l'ordre. Elle lie la poignée de main aux champs qu'ELLE a reçus,
 * pas à ceux de la page : un serveur qui les réécrit la ferait échouer.
 */
export async function openChannelTo<Order extends { channelId: string; opening: string }>(
    ctx: E2eContext,
    spec: {
        /** La commande de la page, ses champs hors canal, et ce qu'elle lie en clair. */
        command: string;
        input: Record<string, unknown>;
        fields: string[];
        /** Ce que la page scelle dans son ouverture. */
        payload?: Uint8Array;
        /** L'ordre attendu par la machine, et les champs en clair tels qu'elle les lit. */
        order: string;
        clear(order: Order): string[];
    }
): Promise<OpenedChannel<Order>> {
    const machine = machineOf(ctx);
    const channelId = randomUUID();
    const opening = await openChannel(deviceCrypto, {
        deviceKey: bytesOf(machine.publicKey),
        payload: spec.payload,
        prologue: channelPrologue({
            deviceId: machine.deviceId,
            channelId,
            kind: spec.order,
            clear: channelClear(spec.fields)
        })
    });
    const answered = ctx.accounts[0].client.send<{ answer: string }>(spec.command, {
        deviceId: machine.deviceId,
        channelId,
        ...spec.input,
        opening: toBase64(opening.message)
    });
    const { payload: order, signed } = await machine.agent.next<Order>(spec.order);
    check(signed, `L’ordre ${spec.order} est arrivé sans signature`);
    const answering = await answerChannel(deviceCrypto, {
        deviceSecret: machine.secret,
        prologue: channelPrologue({
            deviceId: machine.deviceId,
            channelId: order.channelId,
            kind: spec.order,
            clear: channelClear(spec.clear(order))
        }),
        message: bytesOf(order.opening)
    });
    const accepted = await answering.accept();
    machine.agent.send('chan.accept', {
        deviceId: machine.deviceId,
        channelId: order.channelId,
        answer: toBase64(accepted.message)
    });
    const { answer } = await answered;
    const finished = await opening.finish(bytesOf(answer));
    return {
        channelId,
        page: finished.channel,
        machine: accepted.channel,
        order,
        sealedRequest: answering.payload
    };
}

export async function sealed(end: Channel, channelId: string, plain: Uint8Array, last = false): Promise<ChanData> {
    const frame = await end.seal(plain, last);
    return { channelId, seq: frame.seq, last: frame.last, sealed: toBase64(frame.sealed) };
}

export const opened = (end: Channel, frame: ChanData): Promise<Uint8Array> =>
    end.open({ seq: frame.seq, last: frame.last, sealed: bytesOf(frame.sealed) });

/** La prochaine trame poussée à la page du premier compte sous cette commande, pour ce canal. */
export function nextPush<T extends { channelId: string }>(
    ctx: E2eContext,
    command: string,
    channelId: string
): Promise<T> {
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

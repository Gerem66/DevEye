import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ServerMessage } from '@deveye/types';
import {
    answerChannel,
    channelClear,
    channelPrologue,
    fromBase64,
    toBase64,
    utf8,
    webCryptoProvider,
    type Channel
} from '@deveye/types/crypto';

import { ChannelFailure, openChannelOver, type AgentChannel, type ChannelLink } from './transport';

/**
 * Le canal vu du navigateur, face à une machine jouée par le code que l'agent
 * suit lui aussi (`answerChannel`) et à un relais qui ne fait que passer les
 * trames.
 */

const provider = webCryptoProvider();
const DEVICE = '11111111-1111-4111-8111-111111111111';
const CHANNEL = '22222222-2222-4222-8222-222222222222';
const SECRET = new Uint8Array(32).fill(0x42);
const CLEAR = ['80', '24', 'deploy'];

const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);
/** Le temps que le chiffrement du navigateur, qui rend la main entre deux trames, ait tout traité. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 40));

interface Posted {
    command: string;
    payload: { channelId: string; seq?: number; last?: boolean; sealed?: string; credits?: number };
}

/** Le relais : ce que le navigateur poste, et de quoi lui pousser une trame. */
function relay() {
    const listeners = new Set<(msg: ServerMessage) => void>();
    const downs = new Set<() => void>();
    const posted: Posted[] = [];
    let up = true;
    const link: ChannelLink = {
        post(command, payload) {
            if (up) posted.push({ command, payload: payload as Posted['payload'] });
            return up;
        },
        onMessage(fn) {
            listeners.add(fn);
            return () => listeners.delete(fn);
        },
        onDown(fn) {
            downs.add(fn);
            return () => downs.delete(fn);
        }
    };
    return {
        link,
        posted,
        listeners,
        push(command: string, data: unknown) {
            for (const fn of [...listeners]) fn({ command, payload: { ok: true, data } } as ServerMessage);
        },
        drop() {
            up = false;
            for (const fn of [...downs]) fn();
        }
    };
}

/** La machine : lit l'ouverture sous ces champs en clair, et répond. */
async function deviceAnswering(opening: string, clear: readonly string[] = CLEAR, secret: Uint8Array = SECRET) {
    const answering = await answerChannel(provider, {
        deviceSecret: secret,
        prologue: channelPrologue({
            deviceId: DEVICE,
            channelId: CHANNEL,
            kind: 'term.open',
            clear: channelClear(clear)
        }),
        message: fromBase64(opening) ?? assert.fail('ouverture illisible')
    });
    const accepted = await answering.accept();
    return { answer: toBase64(accepted.message), channel: accepted.channel };
}

interface Opened {
    net: ReturnType<typeof relay>;
    channel: AgentChannel;
    device: Channel;
    got: { plain: string; last: boolean }[];
    closes: (string | null)[];
    /** Retient les messages chez le consommateur jusqu'à `release()`. */
    hold(): void;
    release(): void;
}

async function opened(): Promise<Opened> {
    const net = relay();
    const got: Opened['got'] = [];
    const closes: (string | null)[] = [];
    let device: Channel | null = null;
    let gate: Promise<void> | null = null;
    let open = (): void => undefined;
    const channel = await openChannelOver(net.link, provider, await provider.x25519PublicKey(SECRET), CHANNEL, {
        deviceId: DEVICE,
        kind: 'term.open',
        clear: CLEAR,
        open: async ({ channelId, opening }) => {
            assert.equal(channelId, CHANNEL);
            const answered = await deviceAnswering(opening);
            device = answered.channel;
            return { answer: answered.answer };
        },
        onMessage: async (plain, last) => {
            got.push({ plain: text(plain), last });
            if (gate) await gate;
        },
        onClose: (error) => closes.push(error)
    });
    return {
        net,
        channel,
        device: device ?? assert.fail('la machine n’a pas répondu'),
        got,
        closes,
        hold() {
            gate = new Promise((resolve) => {
                open = resolve;
            });
        },
        release() {
            gate = null;
            open();
        }
    };
}

/** Une trame que la machine scelle, telle que le relais la pousse. */
async function fromDevice(device: Channel, plain: string, last = false) {
    const frame = await device.seal(utf8(plain), last);
    return { channelId: CHANNEL, seq: frame.seq, last: frame.last, sealed: toBase64(frame.sealed) };
}

async function openedByDevice(device: Channel, posted: Posted): Promise<string> {
    const { seq, last, sealed } = posted.payload;
    return text(
        await device.open({ seq: seq ?? -1, last: last ?? false, sealed: fromBase64(sealed ?? '') ?? assert.fail() })
    );
}

describe('un canal chiffré vers un agent, côté navigateur', () => {
    it('porte des messages dans les deux sens, dans l’ordre, que le relais ne lit pas', async () => {
        const { net, channel, device, got } = await opened();

        await channel.send(utf8('ls -la\n'));
        await channel.send(utf8('exit\n'));
        assert.deepEqual(
            net.posted.map((p) => [p.command, p.payload.seq]),
            [
                ['chan.data', 0],
                ['chan.data', 1]
            ]
        );
        assert.ok(!atob(net.posted[0].payload.sealed ?? '').includes('ls -la'));
        assert.equal(await openedByDevice(device, net.posted[0]), 'ls -la\n');
        assert.equal(await openedByDevice(device, net.posted[1]), 'exit\n');

        net.push('chan.data', await fromDevice(device, 'total 0\r\n'));
        net.push('chan.data', await fromDevice(device, 'logout\r\n', true));
        await settle();
        assert.deepEqual(got, [
            { plain: 'total 0\r\n', last: false },
            { plain: 'logout\r\n', last: true }
        ]);
    });

    it('lie la poignée de main aux champs en clair : une machine qui en reçoit d’autres ne répond pas', async () => {
        const net = relay();
        let seen = '';
        await assert.rejects(
            openChannelOver(net.link, provider, await provider.x25519PublicKey(SECRET), CHANNEL, {
                deviceId: DEVICE,
                kind: 'term.open',
                clear: CLEAR,
                open: async ({ opening }) => {
                    seen = opening;
                    // Le relais a retiré le compte : sur un agent privilégié, un shell root.
                    return deviceAnswering(opening, ['80', '24', '']);
                },
                onMessage: () => undefined,
                onClose: () => assert.fail('rien n’a été ouvert')
            }),
            /authentication tag/
        );
        assert.ok((await deviceAnswering(seen)).answer.length > 0);
        assert.equal(net.listeners.size, 0);
    });

    it('refuse une réponse qui ne vient pas de la clé de la machine, et le dit à la machine', async () => {
        const net = relay();
        const other = new Uint8Array(32).fill(0x43);
        await assert.rejects(
            openChannelOver(net.link, provider, await provider.x25519PublicKey(SECRET), CHANNEL, {
                deviceId: DEVICE,
                kind: 'term.open',
                clear: CLEAR,
                // Une autre clé ne peut pas lire l'ouverture : elle répond à une ouverture à elle.
                open: async () => {
                    const forged = relay();
                    let answer = '';
                    await openChannelOver(forged.link, provider, await provider.x25519PublicKey(other), CHANNEL, {
                        deviceId: DEVICE,
                        kind: 'term.open',
                        clear: CLEAR,
                        open: async ({ opening }) => {
                            answer = (await deviceAnswering(opening, CLEAR, other)).answer;
                            return { answer };
                        },
                        onMessage: () => undefined,
                        onClose: () => undefined
                    });
                    return { answer };
                },
                onMessage: () => undefined,
                onClose: () => assert.fail('rien n’a été ouvert')
            }),
            (e: unknown) => e instanceof ChannelFailure && /n’a pas prouvé/.test(e.message)
        );
        assert.deepEqual(net.posted, [{ command: 'chan.close', payload: { channelId: CHANNEL } }]);
    });

    it('ne perd pas ce qui arrive avant que la réponse soit lue', async () => {
        const net = relay();
        const got: string[] = [];
        await openChannelOver(net.link, provider, await provider.x25519PublicKey(SECRET), CHANNEL, {
            deviceId: DEVICE,
            kind: 'term.open',
            clear: CLEAR,
            open: async ({ opening }) => {
                const answered = await deviceAnswering(opening);
                net.push('chan.data', await fromDevice(answered.channel, 'un'));
                net.push('chan.data', await fromDevice(answered.channel, 'deux'));
                return { answer: answered.answer };
            },
            onMessage: (plain) => void got.push(text(plain)),
            onClose: () => undefined
        });
        await settle();
        assert.deepEqual(got, ['un', 'deux']);
    });

    it('n’envoie que ce que la machine lui a accordé', async () => {
        const { net, channel } = await opened();
        const sends = Array.from({ length: 34 }, (_, n) => channel.send(utf8(`m${n}`)));
        await settle();
        assert.equal(net.posted.length, 32);

        net.push('chan.credit', { channelId: CHANNEL, credits: 1 });
        await settle();
        assert.equal(net.posted.length, 33);
        // Un crédit pour un autre canal ne débloque rien.
        net.push('chan.credit', { channelId: '33333333-3333-4333-8333-333333333333', credits: 8 });
        await settle();
        assert.equal(net.posted.length, 33);

        net.push('chan.credit', { channelId: CHANNEL, credits: 8 });
        await Promise.all(sends);
        assert.deepEqual(
            net.posted.map((p) => p.payload.seq),
            Array.from({ length: 34 }, (_, n) => n)
        );
    });

    it('rend ses crédits à la machine au rythme où ses messages sont consommés', async () => {
        const { net, device, got, hold, release } = await opened();
        hold();
        for (let n = 0; n < 9; n++) net.push('chan.data', await fromDevice(device, `l${n}`));
        await settle();
        // Le premier message n'est pas consommé : rien n'est lu derrière, rien n'est rendu.
        assert.equal(got.length, 1);
        assert.deepEqual(net.posted, []);

        release();
        await settle();
        assert.equal(got.length, 9);
        assert.deepEqual(net.posted, [{ command: 'chan.credit', payload: { channelId: CHANNEL, credits: 8 } }]);
    });

    it('une trame perdue, rejouée ou modifiée ferme le canal et le dit', async () => {
        const lost = await opened();
        await fromDevice(lost.device, 'perdue');
        lost.net.push('chan.data', await fromDevice(lost.device, 'la suivante'));
        await settle();
        assert.deepEqual(lost.got, []);
        assert.equal(lost.closes.length, 1);
        assert.match(lost.closes[0] ?? '', /perdue ou modifiée/);
        assert.deepEqual(lost.net.posted, [{ command: 'chan.close', payload: { channelId: CHANNEL } }]);
        await assert.rejects(lost.channel.send(utf8('x')), ChannelFailure);

        const replayed = await opened();
        const frame = await fromDevice(replayed.device, 'une fois');
        replayed.net.push('chan.data', frame);
        replayed.net.push('chan.data', frame);
        await settle();
        assert.deepEqual(replayed.got, [{ plain: 'une fois', last: false }]);
        assert.match(replayed.closes[0] ?? '', /perdue ou modifiée/);

        const cut = await opened();
        const whole = await fromDevice(cut.device, 'pas la fin');
        // Le relais la fait passer pour la dernière : le drapeau est scellé avec elle.
        cut.net.push('chan.data', { ...whole, last: true });
        await settle();
        assert.deepEqual(cut.got, []);
        assert.match(cut.closes[0] ?? '', /perdue ou modifiée/);
    });

    it('distingue une session finie d’une session coupée', async () => {
        const ended = await opened();
        ended.net.push('chan.data', await fromDevice(ended.device, 'fin', true));
        ended.net.push('chan.closed', { channelId: CHANNEL });
        await settle();
        assert.deepEqual(ended.got, [{ plain: 'fin', last: true }]);
        assert.deepEqual(ended.closes, [null]);
        // Fermé par la machine : rien ne lui repart.
        assert.deepEqual(ended.net.posted, []);

        const cut = await opened();
        cut.net.push('chan.data', await fromDevice(cut.device, 'en cours'));
        cut.net.push('chan.closed', { channelId: CHANNEL });
        await settle();
        assert.deepEqual(cut.closes, ['La session a été coupée avant sa fin.']);

        const refused = await opened();
        refused.net.push('chan.closed', { channelId: CHANNEL, error: 'La machine s’est déconnectée.' });
        refused.net.push('chan.closed', { channelId: CHANNEL, error: 'deux fois' });
        await settle();
        assert.deepEqual(refused.closes, ['La machine s’est déconnectée.']);
    });

    it('fermer prévient la machine sans rien dire à l’appelant, et une socket tombée ferme tout', async () => {
        const closing = await opened();
        closing.channel.close();
        closing.channel.close();
        assert.deepEqual(closing.net.posted, [{ command: 'chan.close', payload: { channelId: CHANNEL } }]);
        assert.deepEqual(closing.closes, []);
        assert.equal(closing.net.listeners.size, 0);
        await assert.rejects(closing.channel.send(utf8('x')), ChannelFailure);

        const dropped = await opened();
        const waiting = Array.from({ length: 33 }, () => dropped.channel.send(utf8('x')));
        await settle();
        dropped.net.drop();
        assert.deepEqual(dropped.closes, ['La connexion au serveur a été perdue.']);
        await assert.rejects(waiting[32], ChannelFailure);
    });
});

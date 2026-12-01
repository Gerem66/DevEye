import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { terminalClearFields } from '@deveye/types';
import {
    answerChannel,
    channelClear,
    channelPrologue,
    fromHex,
    openChannel,
    toHex,
    utf8,
    webCryptoProvider,
    type Bytes,
    type Channel
} from '@deveye/types/crypto';

/**
 * Écrit `agent/testdata/channel_vectors.json` : des poignées de main et des
 * trames du canal chiffré, à clés fixées, que l'agent (Rust) et le navigateur
 * doivent reproduire à l'octet près. À relancer quand le protocole change, et
 * alors des deux côtés à la fois.
 */

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../agent/testdata/channel_vectors.json');

const hex = (text: string): Bytes => {
    const bytes = fromHex(text);
    if (!bytes) throw new Error(`hex : ${text}`);
    return bytes;
};

interface Case {
    name: string;
    deviceId: string;
    channelId: string;
    kind: string;
    /** Les champs en clair de la demande, dans l'ordre que son genre fixe. */
    fields: readonly string[];
    /** La clé privée de l'appareil, puis les deux éphémères. */
    deviceSecret: string;
    browserEphemeral: string;
    deviceEphemeral: string;
    opening: string;
    reply: string;
    frames: readonly { from: 'browser' | 'device'; plain: string; last?: boolean }[];
}

const CASES: readonly Case[] = [
    {
        name: 'rien que la poignée de main',
        deviceId: '11111111-1111-4111-8111-111111111111',
        channelId: 'c0',
        kind: 'log.sources',
        fields: [],
        deviceSecret: '77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a',
        browserEphemeral: '5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb',
        deviceEphemeral: '4242424242424242424242424242424242424242424242424242424242424242',
        opening: '',
        reply: '',
        frames: []
    },
    {
        name: 'un terminal : des frappes, une sortie, puis chacun sa fin',
        deviceId: '22222222-2222-4222-8222-222222222222',
        channelId: '7f1c9e5a-0001',
        kind: 'term.open',
        fields: terminalClearFields({ cols: 120, rows: 40, user: 'deploy' }),
        deviceSecret: '4242424242424242424242424242424242424242424242424242424242424242',
        browserEphemeral: '1111111111111111111111111111111111111111111111111111111111111111',
        deviceEphemeral: '2222222222222222222222222222222222222222222222222222222222222222',
        opening: '{"term":"xterm-256color"}',
        reply: '{"pid":4242}',
        frames: [
            { from: 'browser', plain: 'ls -la\n' },
            { from: 'device', plain: 'total 0\r\ndrwxr-xr-x  2 deploy deploy 40 nov. 30 12:00 .\r\n' },
            { from: 'browser', plain: 'sudo -s\n' },
            { from: 'browser', plain: 'un mot de passe\n' },
            { from: 'device', plain: '' },
            { from: 'browser', plain: 'exit\n', last: true },
            { from: 'device', plain: 'logout\r\n', last: true }
        ]
    },
    {
        name: 'un chemin accentué en clair, et une trame de plusieurs blocs',
        deviceId: 'device',
        channelId: 'canal',
        kind: 'files.download',
        fields: ['/home/léa/Documents/été 2026/relevé.pdf'],
        deviceSecret: 'a8abababababababababababababababababababababababababababababab6b',
        browserEphemeral: '77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a',
        deviceEphemeral: '5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb',
        opening: '',
        reply: '{"size":1500}',
        frames: [
            { from: 'device', plain: 'é'.repeat(750) },
            { from: 'device', plain: '', last: true }
        ]
    }
];

async function vector(c: Case) {
    const provider = webCryptoProvider();
    const deviceSecret = hex(c.deviceSecret);
    const deviceKey = await provider.x25519PublicKey(deviceSecret);
    const prologue = channelPrologue({
        deviceId: c.deviceId,
        channelId: c.channelId,
        kind: c.kind,
        clear: channelClear(c.fields)
    });
    const opening = await openChannel(provider, {
        deviceKey,
        prologue,
        payload: utf8(c.opening),
        ephemeral: hex(c.browserEphemeral)
    });
    const answering = await answerChannel(provider, { deviceSecret, prologue, message: opening.message });
    const accepted = await answering.accept(utf8(c.reply), hex(c.deviceEphemeral));
    const finished = await opening.finish(accepted.message);

    const ends: Record<'browser' | 'device', Channel> = { browser: finished.channel, device: accepted.channel };
    const frames = [];
    for (const f of c.frames) {
        const sealed = await ends[f.from].seal(utf8(f.plain), f.last ?? false);
        // Chaque trame est rouverte par l'autre bout avant d'être écrite : un vecteur faux ne sort pas.
        await ends[f.from === 'browser' ? 'device' : 'browser'].open(sealed);
        frames.push({
            from: f.from,
            seq: sealed.seq,
            last: sealed.last,
            plain: toHex(utf8(f.plain)),
            sealed: toHex(sealed.sealed)
        });
    }
    return {
        name: c.name,
        deviceId: c.deviceId,
        channelId: c.channelId,
        kind: c.kind,
        fields: c.fields,
        clear: toHex(channelClear(c.fields)),
        deviceSecret: c.deviceSecret,
        deviceKey: toHex(deviceKey),
        browserEphemeral: c.browserEphemeral,
        deviceEphemeral: c.deviceEphemeral,
        prologue: toHex(prologue),
        opening: toHex(utf8(c.opening)),
        openingMessage: toHex(opening.message),
        reply: toHex(utf8(c.reply)),
        replyMessage: toHex(accepted.message),
        binding: toHex(finished.channel.binding),
        frames
    };
}

/** Les champs en clair d'un terminal, tels que chaque bout les tire de sa demande. */
const TERMINALS: readonly { cols: number; rows: number; user?: string }[] = [
    { cols: 120, rows: 40, user: 'deploy' },
    { cols: 80, rows: 24 },
    { cols: 2000, rows: 1, user: 'léa' }
];

const vectors = [];
for (const c of CASES) vectors.push(await vector(c));
const terminals = TERMINALS.map((open) => ({ ...open, clear: toHex(channelClear(terminalClearFields(open))) }));
writeFileSync(
    OUT,
    `${JSON.stringify({ protocol: 'Noise_NK_25519_AESGCM_SHA256', label: 'deveye-chan/1', vectors, terminals }, null, 2)}\n`
);
console.log(`gen-channel-vectors: ${vectors.length} vecteur(s) écrits dans agent/testdata/channel_vectors.json`);

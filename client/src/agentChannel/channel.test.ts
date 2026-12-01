import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { terminalClearFields } from '@deveye/types';
import {
    channelClear,
    channelPrologue,
    fromHex,
    openChannel,
    toHex,
    webCryptoProvider,
    type Bytes,
    type CryptoProvider
} from '@deveye/types/crypto';
import { pureProvider } from '@deveye/types/crypto/pure';

/**
 * Le canal chiffré vers un agent, côté navigateur, contre les vecteurs que
 * l'agent relit de son côté (`agent/src/channel.rs`) : les deux doivent écrire
 * et lire les mêmes octets. Le fichier se régénère par
 * `npm run gen:channel-vectors`, et jamais d'un seul côté.
 */

interface Vector {
    name: string;
    deviceId: string;
    channelId: string;
    kind: string;
    fields: string[];
    clear: string;
    deviceKey: string;
    browserEphemeral: string;
    prologue: string;
    opening: string;
    openingMessage: string;
    reply: string;
    replyMessage: string;
    binding: string;
    frames: { from: 'browser' | 'device'; seq: number; last: boolean; plain: string; sealed: string }[];
}

interface TerminalVector {
    cols: number;
    rows: number;
    user?: string;
    clear: string;
}

const { protocol, vectors, terminals } = JSON.parse(
    readFileSync(new URL('../../../agent/testdata/channel_vectors.json', import.meta.url), 'utf8')
) as { protocol: string; vectors: Vector[]; terminals: TerminalVector[] };

const hex = (text: string): Bytes => fromHex(text) ?? assert.fail(`hex : ${text}`);

const PROVIDERS: readonly CryptoProvider[] = [webCryptoProvider(), pureProvider()];

describe('le canal chiffré vers un agent', () => {
    it('lit les vecteurs du protocole attendu', () => {
        assert.equal(protocol, 'Noise_NK_25519_AESGCM_SHA256');
        assert.ok(vectors.length >= 3);
    });

    it('lie un terminal aux champs que l’agent lie de son côté', () => {
        assert.ok(terminals.length >= 3);
        for (const { clear, ...open } of terminals) {
            assert.equal(toHex(channelClear(terminalClearFields(open))), clear);
        }
    });

    for (const provider of PROVIDERS) {
        for (const v of vectors) {
            it(`écrit et lit les octets que l’agent attend (${provider.kind}) : ${v.name}`, async () => {
                const clear = channelClear(v.fields);
                assert.equal(toHex(clear), v.clear);
                const prologue = channelPrologue({
                    deviceId: v.deviceId,
                    channelId: v.channelId,
                    kind: v.kind,
                    clear
                });
                assert.equal(toHex(prologue), v.prologue);

                const opening = await openChannel(provider, {
                    deviceKey: hex(v.deviceKey),
                    prologue,
                    payload: hex(v.opening),
                    ephemeral: hex(v.browserEphemeral)
                });
                assert.equal(toHex(opening.message), v.openingMessage);
                const { payload, channel } = await opening.finish(hex(v.replyMessage));
                assert.equal(toHex(payload), v.reply);
                assert.equal(toHex(channel.binding), v.binding);

                for (const f of v.frames) {
                    if (f.from === 'browser') {
                        const frame = await channel.seal(hex(f.plain), f.last);
                        assert.deepEqual([frame.seq, frame.last, toHex(frame.sealed)], [f.seq, f.last, f.sealed]);
                    } else {
                        const plain = await channel.open({ seq: f.seq, last: f.last, sealed: hex(f.sealed) });
                        assert.equal(toHex(plain), f.plain);
                    }
                }
            });
        }
    }
});

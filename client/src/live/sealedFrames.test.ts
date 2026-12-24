import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { LIVE_SEALED_CURSOR_MAX, LIVE_SEALED_SAY_MAX, SAY_MAX_LENGTH, type LiveCursor } from '@deveye/types';
import { cellCipher, newItemKey, webCryptoProvider, type CellKeys, type ItemCipher } from '@deveye/types/crypto';

import {
    inOrder,
    latestWins,
    openCursor,
    openEach,
    openSay,
    sealCursor,
    sealedPoster,
    sealSay,
    type LiveCursorCodec
} from './sealedFrames';

const provider = webCryptoProvider();

async function itemKey(): Promise<ItemCipher> {
    const keys: CellKeys = { current: 1, keys: new Map([[1, await provider.importAesKey(provider.randomBytes(32))]]) };
    return (await newItemKey(provider, cellCipher(provider, 'whiteboard', keys), 'boardKey')).cipher;
}

/** Le codec d'une connexion, comme un module le donne : sous la clé d'un élément, lié à qui scelle. */
const codecOf = (cipher: ItemCipher, connId: string): LiveCursorCodec => ({
    seal: (plain) => cipher.seal(plain, 'live', connId),
    open: (sealed, from) => cipher.tryOpen(sealed, 'live', from)
});

const NEAR: LiveCursor = { x: 1, y: 2, kind: 'text' };
/** Des coordonnées à dix-sept chiffres, les plus longues à écrire. */
const FAR: LiveCursor = { x: -2e6 / 3, y: 1e-7 / 3, kind: 'grabbing' };

describe('les trames d’un canal scellé', () => {
    it('rend la position scellée par une connexion, à qui a la clé et la tient pour la sienne', async () => {
        const cipher = await itemKey();
        const [alice, bob] = [codecOf(cipher, 'conn-a'), codecOf(cipher, 'conn-b')];
        const sealed = await sealCursor(alice, FAR);

        assert.deepEqual(await openCursor(bob, sealed, 'conn-a'), FAR);
        // Prêtée à une autre connexion, ou lue sous une autre clé, elle ne s'ouvre pas.
        assert.equal(await openCursor(bob, sealed, 'conn-b'), null);
        assert.equal(await openCursor(codecOf(await itemKey(), 'conn-b'), sealed, 'conn-a'), null);
        assert.ok(!sealed.includes('666666'));
    });

    it('donne à toute position la même taille, sous le plafond du serveur', async () => {
        const alice = codecOf(await itemKey(), 'conn-a');
        const sizes = await Promise.all([NEAR, FAR].map(async (cursor) => (await sealCursor(alice, cursor)).length));
        assert.equal(sizes[0], sizes[1]);
        assert.ok(sizes[0] <= LIVE_SEALED_CURSOR_MAX);
    });

    it('rend le texte d’une bulle tel qu’il a été tapé, à taille fixe', async () => {
        const cipher = await itemKey();
        const [alice, bob] = [codecOf(cipher, 'conn-a'), codecOf(cipher, 'conn-b')];
        const texts = [
            'a',
            'Ligne « un »\n\tligne "deux" \\ fin',
            'é'.repeat(SAY_MAX_LENGTH),
            '😀'.repeat(SAY_MAX_LENGTH / 2),
            `seul \ud83d`
        ];
        const sizes: number[] = [];
        for (const text of texts) {
            const sealed = await sealSay(alice, text);
            sizes.push(sealed.length);
            assert.equal(await openSay(bob, sealed, 'conn-a'), text);
            assert.equal(await openSay(bob, sealed, 'conn-b'), null);
        }
        assert.deepEqual([...new Set(sizes)].length, 1);
        assert.ok(sizes[0] <= LIVE_SEALED_SAY_MAX);
    });

    it('ne rend que ce qui est une position, ou le texte d’une bulle', async () => {
        const alice = codecOf(await itemKey(), 'conn-a');
        const says = async (plain: string): Promise<string | null> =>
            openSay({ seal: alice.seal, open: async () => plain }, 'x', 'conn-a');
        const points = async (plain: string): Promise<LiveCursor | null> =>
            openCursor({ seal: alice.seal, open: async () => plain }, 'x', 'conn-a');

        // Une bulle n'est pas une position, ni l'inverse.
        assert.equal(await openCursor(alice, await sealSay(alice, 'bonjour'), 'conn-a'), null);
        assert.equal(await openSay(alice, await sealCursor(alice, NEAR), 'conn-a'), null);
        assert.equal(await points('{"x":1,"y":2,"kind":"laser"}'), null);
        assert.equal(await points('{"x":1e9,"y":2,"kind":"text"}'), null);
        assert.equal(await points('pas du JSON'), null);
        assert.equal(await says(JSON.stringify('x'.repeat(SAY_MAX_LENGTH + 1))), null);
        assert.equal(await says(JSON.stringify('\n'.repeat(20))), null);
        assert.equal(await says('{"text":"objet"}'), null);
        assert.equal(await says('"ouvert"'), 'ouvert');
        // Un codec qui lève vaut un sceau qui ne s'ouvre pas.
        const broken: LiveCursorCodec = { seal: alice.seal, open: () => Promise.reject(new Error('panne')) };
        assert.equal(await openCursor(broken, 'x', 'conn-a'), null);
        assert.equal(await openCursor(alice, 'pas un sceau', 'conn-a'), null);
    });

    it('ouvre dans une liste ce qui est scellé, et en retire ce qui ne s’ouvre pas', async () => {
        const cipher = await itemKey();
        const [alice, bob] = [codecOf(cipher, 'conn-a'), codecOf(cipher, 'conn-b')];
        const entries = [
            { connId: 'conn-a', cursor: { sealed: await sealCursor(alice, NEAR) } },
            { connId: 'conn-c', cursor: FAR },
            { connId: 'conn-d', cursor: { sealed: await sealCursor(alice, NEAR) } }
        ];
        const read = (entry: (typeof entries)[number]) => entry.cursor;

        const opened = await openEach(entries, read, bob, openCursor);
        assert.deepEqual(
            opened.map(({ entry, value }) => [entry.connId, value]),
            [
                ['conn-a', NEAR],
                ['conn-c', FAR]
            ]
        );
        // Sans codec, rien de scellé n'est montré.
        const blind = await openEach(entries, read, null, openCursor);
        assert.deepEqual(
            blind.map(({ entry }) => entry.connId),
            ['conn-c']
        );
    });

    it('fait partir les trames dans l’ordre demandé, sans celle dont le sceau échoue', async () => {
        const lane = inOrder();
        const sent: string[] = [];
        const after = (ms: number, name: string) => async (): Promise<void> => {
            await new Promise((resolve) => setTimeout(resolve, ms));
            sent.push(name);
        };
        lane(after(20, 'lente'));
        lane(() => Promise.reject(new Error('sceau refusé')));
        lane(after(0, 'rapide'));
        await new Promise<void>((resolve) => lane(async () => resolve()));
        assert.deepEqual(sent, ['lente', 'rapide']);
    });

    it('ne poste rien en clair sous un codec, et garde l’ordre jusqu’au retrait', async () => {
        const alice = codecOf(await itemKey(), 'conn-a');
        const sent: unknown[] = [];
        // Le premier sceau traîne, le deuxième échoue : ni l'un ni l'autre ne dérange la suite.
        let calls = 0;
        const slow: LiveCursorCodec = {
            open: alice.open,
            seal: async (plain) => {
                calls += 1;
                if (calls === 1) await new Promise((resolve) => setTimeout(resolve, 20));
                if (calls === 2) throw new Error('sceau refusé');
                return alice.seal(plain);
            }
        };
        const post = sealedPoster(slow, sealCursor, (cursor) => sent.push(cursor));
        post(NEAR);
        post(FAR);
        post(NEAR);
        post(null);
        await new Promise((resolve) => setTimeout(resolve, 60));

        assert.equal(sent.length, 3);
        assert.equal(sent[2], null);
        const sealed = sent.slice(0, 2) as { sealed: string }[];
        assert.deepEqual(await Promise.all(sealed.map((one) => openCursor(alice, one.sealed, 'conn-a'))), [NEAR, NEAR]);
        assert.ok(!JSON.stringify(sent).includes('"x"'));

        // Sans codec, la trame part telle quelle, dans le tic.
        const clear: unknown[] = [];
        sealedPoster(null, sealCursor, (cursor) => clear.push(cursor))(NEAR);
        assert.deepEqual(clear, [NEAR]);
    });

    it('n’applique pas une trame ouverte après une plus récente', () => {
        const ranks = latestWins();
        const [first, second, third] = [ranks.next(), ranks.next(), ranks.next()];
        assert.equal(ranks.settle(second), true);
        assert.equal(ranks.settle(first), false);
        assert.equal(ranks.settle(third), true);
    });
});

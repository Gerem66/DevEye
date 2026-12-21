import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { keyStanding, type KeyPins } from '@deveye/types/crypto';

import { cryptoProvider } from '@/crypto/provider';
import { fakeSpace, type FakeSpace } from './memberKeys.fake';
import { createKeyBook, type KeyBook, type PinsConnection } from './pins';
import type { Keyring } from './ring';

const provider = await cryptoProvider();

const ME = 1;
const SACHA = 2;
const NOA = 3;

async function space(): Promise<FakeSpace> {
    const s = await fakeSpace(provider);
    for (const userId of [ME, SACHA, NOA]) await s.join(userId, 'write');
    return s;
}

interface Device {
    book: KeyBook;
    confirmed: number;
    emitted: number;
}

/** Un appareil du compte `ME`. `conn` : sa socket, quand un test veut s'y glisser. */
function device(s: FakeSpace, conn: PinsConnection = s.conn(ME), ring: Keyring = s.ring(ME)): Device {
    const state: Device = { confirmed: 0, emitted: 0, book: null as unknown as KeyBook };
    state.book = createKeyBook({
        provider: cryptoProvider,
        connectionFor: () => conn,
        activeInstance: () => null,
        keyring: async () => ring,
        confirmed: () => void (state.confirmed += 1)
    });
    state.book.subscribe(() => void (state.emitted += 1));
    return state;
}

const named = (s: FakeSpace, userId: number) => ({ userId, publicKey: s.ring(userId).identity?.publicKey ?? '' });
const standing = (pins: KeyPins | null, member: { userId: number; publicKey: string }) =>
    keyStanding(pins ?? new Map(), member.userId, member.publicKey);
const writes = (s: FakeSpace): number => s.sent.filter(([, command]) => command === 'identity.pinsSet').length;

describe('ce qu’un compte retient des clés des autres', () => {
    it('retient la clé vue pour la première fois, sert son membre, et ne réécrit rien ensuite', async () => {
        const s = await space();
        const d = device(s);
        assert.equal(d.book.pins(), null);
        const members = [named(s, SACHA), named(s, NOA)];

        assert.deepEqual(await d.book.admit(null, s.ring(ME), members), members);
        assert.deepEqual(
            [standing(d.book.pins(), members[0]), standing(d.book.pins(), members[1])],
            ['known', 'known']
        );
        assert.deepEqual([s.pins.get(ME)?.revision, writes(s)], [1, 1]);

        const [seen, emitted] = [d.book.pins(), d.emitted];
        assert.deepEqual(await d.book.admit(null, s.ring(ME), members), members);
        assert.equal(writes(s), 1);
        // Le même objet tant que rien n'a changé : un écran qui s'y abonne ne tourne pas en rond.
        assert.equal(d.book.pins(), seen);
        assert.equal(d.emitted, emitted);
    });

    it('se relit d’un autre appareil du compte, et de lui seul', async () => {
        const s = await space();
        await device(s).book.admit(null, s.ring(ME), [named(s, SACHA)]);

        const second = device(s);
        await second.book.admit(null, s.ring(ME), []);
        assert.equal(standing(second.book.pins(), named(s, SACHA)), 'known');

        // Rangée sous le compte d'un autre, la liste ne s'ouvre pas : il repart de rien.
        s.pins.set(SACHA, s.pins.get(ME)!);
        const theirs = device(s, s.conn(SACHA), s.ring(SACHA));
        await theirs.book.admit(null, s.ring(SACHA), []);
        assert.equal(theirs.book.pins()?.size, 0);
    });

    it('retient le membre dont la clé a changé, jusqu’à ce que le compte la confirme', async () => {
        const s = await space();
        const d = device(s);
        await d.book.admit(null, s.ring(ME), [named(s, SACHA), named(s, NOA)]);
        await s.rekey(SACHA);
        const [sacha, noa] = [named(s, SACHA), named(s, NOA)];

        assert.deepEqual(await d.book.admit(null, s.ring(ME), [sacha, noa]), [noa]);
        assert.equal(standing(d.book.pins(), sacha), 'changed');
        assert.equal(writes(s), 1);

        await d.book.confirm(SACHA, sacha.publicKey);
        assert.equal(d.confirmed, 1);
        assert.equal(standing(d.book.pins(), sacha), 'verified');
        assert.deepEqual(await d.book.admit(null, s.ring(ME), [sacha, noa]), [sacha, noa]);
    });

    it('relit et refait quand un autre appareil du compte a écrit entre-temps, sans rien perdre de ce qu’il a noté', async () => {
        const s = await space();
        const other = device(s);
        let raced = false;
        const racing = {
            send: async (command: string, input: unknown) => {
                if (command === 'identity.pinsSet' && !raced) {
                    raced = true;
                    await other.book.confirm(NOA, named(s, NOA).publicKey);
                }
                return (s.conn(ME).send as (command: string, input: unknown) => Promise<unknown>)(command, input);
            }
        } as PinsConnection;
        const d = device(s, racing);

        assert.deepEqual(await d.book.admit(null, s.ring(ME), [named(s, SACHA)]), [named(s, SACHA)]);
        assert.deepEqual(
            [standing(d.book.pins(), named(s, SACHA)), standing(d.book.pins(), named(s, NOA))],
            ['known', 'verified']
        );
        assert.equal(s.pins.get(ME)?.revision, 2);
    });

    it('repart de rien quand la liste rangée ne s’ouvre pas', async () => {
        const s = await space();
        s.pins.set(ME, { sealed: `P1.${'A'.repeat(60)}`, revision: 4 });
        const d = device(s);
        assert.deepEqual(await d.book.admit(null, s.ring(ME), [named(s, SACHA)]), [named(s, SACHA)]);
        assert.equal(s.pins.get(ME)?.revision, 5);
    });

    it('ne sert que ceux qu’elle retenait déjà quand elle ne peut pas être rangée', async () => {
        const s = await space();
        const d = device(s);
        await d.book.admit(null, s.ring(ME), [named(s, SACHA)]);
        s.member(ME).locked = true;
        assert.deepEqual(await d.book.admit(null, s.ring(ME), [named(s, SACHA), named(s, NOA)]), [named(s, SACHA)]);
        await assert.rejects(d.book.confirm(NOA, named(s, NOA).publicKey), (e: unknown) => {
            return (e as { code?: unknown }).code === 'locked';
        });
        assert.equal(d.confirmed, 0);
    });

    it('ne sert personne depuis un compte sans paire de clés, et oublie ce qu’il a lu au verrouillage', async () => {
        const s = await space();
        const d = device(s);
        assert.deepEqual(await d.book.admit(null, { ...s.ring(ME), identity: null }, [named(s, SACHA)]), []);
        assert.equal(writes(s), 0);

        await d.book.admit(null, s.ring(ME), [named(s, SACHA)]);
        assert.ok(d.book.pins());
        d.book.forget(null);
        assert.equal(d.book.pins(), null);
    });
});

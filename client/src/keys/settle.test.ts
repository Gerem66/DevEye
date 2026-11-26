import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cellCipher, sealedKid } from '@deveye/types/crypto';

import { cryptoProvider } from '@/crypto/provider';
import { enablePasswordEncryption, type AccountConnection } from './account';
import { derive, fakeAccount, proofs, type FakeAccount, type FakeCell } from './account.fake';
import { loadKeyring, type KeyConnection, type Keyring } from './ring';
import { settleAccountTier, type SettleConnection } from './settle';

const provider = await cryptoProvider();

const conn = (account: FakeAccount): AccountConnection & KeyConnection & SettleConnection =>
    account as unknown as AccountConnection & KeyConnection & SettleConnection;

/** Le trousseau d'un compte sans chiffrement par mot de passe : le serveur remet sa clé. */
async function heldRing(account: FakeAccount): Promise<Keyring> {
    const ring = await loadKeyring(provider, conn(account), null);
    assert.ok(ring);
    return ring;
}

/** Le compte active le chiffrement par mot de passe : son trousseau, sous la clé neuve. */
async function enabled(account: FakeAccount): Promise<Keyring> {
    const { keys } = await enablePasswordEncryption(conn(account), account.password, false, derive, proofs);
    const ring = await loadKeyring(provider, conn(account), keys.kek);
    assert.ok(ring);
    return ring;
}

const sealedCell = async (ring: Keyring, ref: string, plain: string): Promise<FakeCell> => ({
    ref,
    feature: 'password',
    label: 'entry',
    legacy: null,
    sealed: await cellCipher(provider, 'password', ring).seal(plain, 'entry')
});

const opened = (ring: Keyring, cell: FakeCell): Promise<string | null> =>
    cellCipher(provider, 'password', ring).tryOpen(cell.sealed ?? '', 'entry');

describe('settleAccountTier', () => {
    it('rescelle sous la clé neuve ce que scellait la clé que le serveur gardait, puis la lui fait oublier', async () => {
        const account = fakeAccount();
        const before = await heldRing(account);
        account.cells.push(await sealedCell(before, 'a', 'premier'), await sealedCell(before, 'b', 'second'));

        const ring = await enabled(account);
        assert.deepEqual([ring.current, ring.retiring, ring.draining, ring.held], [2, [1], true, false]);

        assert.deepEqual(await settleAccountTier(provider, conn(account), ring), { settled: true, dropped: 1 });
        assert.deepEqual(
            account.cells.map((c) => sealedKid(c.sealed ?? '')),
            [2, 2]
        );
        assert.deepEqual(await Promise.all(account.cells.map((c) => opened(ring, c))), ['premier', 'second']);
        assert.deepEqual(
            account.keys.map((k) => [k.kid, k.state, k.held]),
            [[2, 'current', null]]
        );
    });

    it('scelle ce qui était resté sous un étage du serveur, qu’il ouvre une dernière fois', async () => {
        const account = fakeAccount();
        const ring = await enabled(account);
        account.cells.push({
            ref: 'a',
            feature: 'password',
            label: 'entry',
            legacy: 'une entrée d’avant',
            sealed: null
        });

        const outcome = await settleAccountTier(provider, conn(account), ring);
        assert.equal(outcome.settled, true);
        assert.equal(account.cells[0].legacy, null);
        assert.equal(await opened(ring, account.cells[0]), 'une entrée d’avant');
    });

    it('ne demande rien quand tout est déjà sous la clé courante', async () => {
        const account = fakeAccount();
        const ring = await heldRing(account);
        account.cells.push(await sealedCell(ring, 'a', 'à jour'));
        account.sent.length = 0;

        assert.deepEqual(await settleAccountTier(provider, conn(account), ring), { settled: true, dropped: 0 });
        assert.deepEqual(
            account.sent.map(([command]) => command),
            ['clientKeys.pending']
        );
    });

    it('s’arrête sur une session reverrouillée, sans rien perdre ni rien oublier', async () => {
        const account = fakeAccount();
        const before = await heldRing(account);
        account.cells.push(await sealedCell(before, 'a', 'en attente'));
        const ring = await enabled(account);
        account.unlocked = false;

        assert.deepEqual(await settleAccountTier(provider, conn(account), ring), { settled: false, dropped: 0 });
        assert.equal(sealedKid(account.cells[0].sealed ?? ''), 1);
        assert.equal(account.keys.length, 2);
    });

    it('garde la clé en retrait tant qu’une cellule reste dessous, même illisible ici', async () => {
        const account = fakeAccount();
        const before = await heldRing(account);
        const cell = await sealedCell(before, 'a', 'abîmée');
        // Le contenu d'une autre cellule sous la même clé : elle ne s'ouvre pas sous ce nom.
        cell.sealed = await cellCipher(provider, 'pdf', before).seal('abîmée', 'signature');
        account.cells.push(cell);
        const ring = await enabled(account);

        assert.deepEqual(await settleAccountTier(provider, conn(account), ring), { settled: false, dropped: 0 });
        assert.deepEqual(
            account.keys.map((k) => k.kid),
            [1, 2]
        );
    });
});

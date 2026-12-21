import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cellCipher, type AesKey } from '@deveye/types/crypto';

import { cryptoProvider } from '@/crypto/provider';
import { enablePasswordEncryption, type AccountConnection } from './account';
import { derive, fakeAccount, proofs, type FakeAccount } from './account.fake';
import { createCipherSource, type CipherSource } from './cipher';
import type { MemberKeyConnection } from './memberKeys';
import { RecoveryCodePendingError } from './recoveryCover';
import { loadKeyring, type KeyConnection, type Keyring, type WorkspaceKeyring } from './ring';
import type { SettleConnection } from './settle';

const provider = await cryptoProvider();

type Conn = AccountConnection & KeyConnection & SettleConnection & MemberKeyConnection;

const conn = (account: FakeAccount): Conn => account as unknown as Conn;

interface Bench {
    source: CipherSource;
    /** Le trousseau que l'onglet rendra à la prochaine demande ; `null` : il faudrait le mot de passe. */
    ring: Keyring | null;
    refreshed: number;
    /** Le code de récupération du compte ne couvre pas encore ses clés. */
    recoveryLags: boolean;
    /** Ce que fait le compte de la fenêtre du code neuf : il le note, ou l'écarte. */
    notes: boolean;
    covers: number;
}

/** Une source de chiffres sur un compte de papier, dans un espace personnel ou partagé. */
function bench(
    account: FakeAccount,
    workspace: { id: number; kind: 'personal' | 'shared' },
    shared?: WorkspaceKeyring
) {
    const state: Bench = {
        ring: null,
        refreshed: 0,
        recoveryLags: false,
        notes: true,
        covers: 0,
        source: createCipherSource({
            provider: cryptoProvider,
            agent: {
                keyring: async () => {
                    if (!state.ring) throw new Error('mot de passe demandé');
                    return state.ring;
                },
                peek: async () => state.ring,
                workspaceKeyring: async () => {
                    if (!shared) throw new Error('pas un espace partagé');
                    return shared;
                },
                rereadWorkspaces: () => undefined,
                refresh: async () => void (state.refreshed += 1),
                held: () => (state.ring ? { ring: state.ring, source: 'password' } : null)
            },
            activeInstance: () => null,
            activeWorkspace: () => workspace,
            connectionFor: () => conn(account),
            recoveryLags: async () => state.recoveryLags,
            coverRecovery: async (_instanceId, ring) => {
                state.covers += 1;
                if (!state.notes) throw new RecoveryCodePendingError();
                state.recoveryLags = false;
                return ring;
            },
            sealable: () => false,
            passwordEncryption: () => true,
            admit: async (_instanceId, _ring, members) => [...members]
        })
    };
    return state;
}

const PERSONAL = { id: 1, kind: 'personal' } as const;

describe('le chiffre remis à un module', () => {
    it('scelle sous les clés du compte, pour cette fonctionnalité et ce nom seulement', async () => {
        const account = fakeAccount();
        const b = bench(account, PERSONAL);
        b.ring = await loadKeyring(provider, conn(account), null);

        const vault = await b.source.cipher('password', 'workspace');
        const sealed = await vault.seal('secret', 'entry');
        assert.equal(await vault.open(sealed, 'entry'), 'secret');
        assert.equal(await vault.tryOpen(sealed, 'autre'), null);
        assert.equal(await (await b.source.cipher('pdf', 'workspace')).tryOpen(sealed, 'entry'), null);
        assert.equal(await vault.tryOpen('pas une cellule', 'entry'), null);
        await assert.rejects(vault.open('pas une cellule', 'entry'));
    });

    it('ne dit pas zero knowledge quand le serveur garde la clé', async () => {
        const account = fakeAccount();
        const b = bench(account, PERSONAL);
        b.ring = await loadKeyring(provider, conn(account), null);
        assert.equal((await b.source.cipher('password', 'workspace')).protection, 'escrowed');
    });

    it('le dit pour un compte chiffré par mot de passe, une fois plus rien sous l’ancienne clé', async () => {
        const account = fakeAccount();
        const before = await loadKeyring(provider, conn(account), null);
        assert.ok(before);
        account.cells.push({
            ref: 'a',
            feature: 'password',
            label: 'entry',
            legacy: null,
            sealed: await cellCipher(provider, 'password', before).seal('ancienne', 'entry')
        });
        const { keys } = await enablePasswordEncryption(conn(account), account.password, false, derive, proofs);
        const b = bench(account, PERSONAL);
        b.ring = await loadKeyring(provider, conn(account), keys.kek);

        const cipher = await b.source.cipher('password', 'workspace');
        assert.equal(cipher.protection, 'zeroKnowledge');
        assert.equal(await cipher.open(account.cells[0].sealed ?? '', 'entry'), 'ancienne');
        assert.equal(account.keys.length, 1);
        assert.equal(b.refreshed, 1);
    });

    it('ne le dit pas tant que la conversion n’a pas pu finir, et la retente à la demande suivante', async () => {
        const account = fakeAccount();
        const { keys } = await enablePasswordEncryption(conn(account), account.password, false, derive, proofs);
        account.cells.push({ ref: 'a', feature: 'password', label: 'entry', legacy: 'd’avant', sealed: null });
        const b = bench(account, PERSONAL);
        b.ring = await loadKeyring(provider, conn(account), keys.kek);

        account.unlocked = false;
        assert.equal((await b.source.cipher('password', 'workspace')).protection, 'escrowed');
        account.unlocked = true;
        assert.equal((await b.source.cipher('password', 'workspace')).protection, 'zeroKnowledge');
        assert.equal(account.cells[0].legacy, null);
    });

    it('ne rend aucun chiffre, et n’amène rien, sous une clé que le code de récupération ne couvre pas encore', async () => {
        const account = fakeAccount();
        const { keys } = await enablePasswordEncryption(conn(account), account.password, false, derive, proofs);
        account.cells.push({ ref: 'a', feature: 'password', label: 'entry', legacy: 'd’avant', sealed: null });
        const b = bench(account, PERSONAL);
        b.ring = await loadKeyring(provider, conn(account), keys.kek);
        account.sent.length = 0;

        b.recoveryLags = true;
        b.notes = false;
        b.source.warm();
        // Qui ne fait que regarder trouve l'étage verrouillé, sans qu'aucune fenêtre s'ouvre.
        assert.deepEqual(await b.source.look('password', 'workspace'), { status: { state: 'locked' }, cipher: null });
        assert.equal(await b.source.peek('password', 'workspace'), null);
        assert.equal(b.covers, 0);
        // Qui demande le chiffre se voit proposer le code, et n'obtient rien s'il l'écarte.
        await assert.rejects(b.source.cipher('password', 'workspace'), RecoveryCodePendingError);
        assert.equal(b.covers, 1);
        assert.equal(account.cells[0].legacy, 'd’avant');
        assert.deepEqual(account.sent, []);

        // Le code noté, le chiffre est rendu et la passe convertit.
        b.notes = true;
        assert.equal((await b.source.cipher('password', 'workspace')).protection, 'zeroKnowledge');
        assert.equal(b.covers, 2);
        assert.equal(account.cells[0].legacy, null);
        assert.equal((await b.source.look('password', 'workspace')).status.state, 'ready');
    });

    it('prend les clés de l’espace partagé actif, que le serveur garde, sauf pour ce qui est au compte', async () => {
        const account = fakeAccount();
        const key = await provider.importAesKey(provider.randomBytes(32));
        const shared: WorkspaceKeyring = {
            current: 4,
            keys: new Map<number, AesKey>([[4, key]]),
            lost: new Set([3])
        };
        const b = bench(account, { id: 9, kind: 'shared' }, shared);
        b.ring = await loadKeyring(provider, conn(account), null);
        account.sent.length = 0;

        const inSpace = await b.source.cipher('password', 'workspace');
        const sealed = await inSpace.seal('du coffre partagé', 'entry');
        assert.match(sealed, /^S1\.4\./);
        assert.equal(inSpace.protection, 'escrowed');
        assert.deepEqual(account.sent, []);

        const mine = await b.source.cipher('pdf', 'account');
        assert.match(await mine.seal('une signature', 'signature'), /^S1\.1\./);

        // Une clé de fonctionnalité que l'espace a abandonnée : ce qui reste dessous est perdu, pas seulement illisible.
        assert.deepEqual(
            [inSpace.isLost('S1.3.AAAA'), inSpace.isLost(sealed), mine.isLost('S1.3.AAAA')],
            [true, false, false]
        );
    });

    it('ne dit rien de perdu sous les clés du compte : celle qu’un mot de passe oublié emporte n’a rien scellé', async () => {
        const account = fakeAccount();
        account.lost = [1];
        const b = bench(account, { id: 3, kind: 'personal' });
        b.ring = await loadKeyring(provider, conn(account), null);
        // Son rang ne se redonne pas.
        assert.equal(b.ring?.current, 2);

        const cipher = await b.source.cipher('notes', 'workspace');
        const sealed = await cipher.seal('une note', 'body');
        assert.deepEqual([cipher.isLost('S1.1.AAAA'), cipher.isLost(sealed)], [false, false]);
        assert.equal(await cipher.tryOpen('S1.1.AAAA', 'body'), null);
    });

    it('convertit dès que l’onglet reçoit ses clés, sans attendre un module', async () => {
        const account = fakeAccount();
        const before = await loadKeyring(provider, conn(account), null);
        assert.ok(before);
        account.cells.push({
            ref: 'a',
            feature: 'password',
            label: 'entry',
            legacy: null,
            sealed: await cellCipher(provider, 'password', before).seal('ancienne', 'entry')
        });
        const { keys } = await enablePasswordEncryption(conn(account), account.password, false, derive, proofs);
        const b = bench(account, PERSONAL);

        b.source.warm();
        assert.equal(account.keys.length, 2);
        b.ring = await loadKeyring(provider, conn(account), keys.kek);
        b.source.warm();
        // La même passe que celle d'un module qui demanderait son chiffre : il l'attend, sans la refaire.
        assert.equal((await b.source.cipher('password', 'workspace')).protection, 'zeroKnowledge');
        assert.equal(account.keys.length, 1);
        assert.equal(account.sent.filter(([command]) => command === 'clientKeys.stale').length, 1);
    });

    it('scelle pour le compte d’une autre instance, dont l’invite ne s’ouvre que si l’onglet n’a pas ses clés', async () => {
        const account = fakeAccount();
        const b = bench(account, PERSONAL);
        const ring = await loadKeyring(provider, conn(account), null);
        let prompts = 0;
        const unlock = async (): Promise<void> => {
            prompts += 1;
            b.ring = ring;
        };
        const cipher = await b.source.accountOn(7, 'notes', unlock);
        assert.equal(prompts, 1);
        assert.equal(await cipher.open(await cipher.seal('x', 'note'), 'note'), 'x');

        await b.source.accountOn(7, 'notes', unlock);
        assert.equal(prompts, 1);

        // L'invite refermée sans avoir rien donné.
        b.ring = null;
        await assert.rejects(
            b.source.accountOn(7, 'notes', async () => undefined),
            /n’ont pas pu être ouvertes/
        );

        // Là-bas, le code ne couvre pas les clés : rien ne s'y scelle, et la fenêtre ne s'ouvre pas d'ici.
        b.ring = ring;
        b.recoveryLags = true;
        await assert.rejects(b.source.accountOn(7, 'notes', unlock), /Votre compte là-bas doit d’abord noter/);
        assert.equal(b.covers, 0);
    });

    it('sans invite, ne rend rien à un onglet qui n’a pas les clés', async () => {
        const account = fakeAccount();
        const b = bench(account, PERSONAL);
        assert.equal(await b.source.peek('password', 'workspace'), null);
        await assert.rejects(b.source.cipher('password', 'workspace'), /mot de passe demandé/);

        b.ring = await loadKeyring(provider, conn(account), null);
        const cipher = await b.source.peek('password', 'workspace');
        assert.ok(cipher);
        assert.equal(await cipher.open(await cipher.seal('x', 'entry'), 'entry'), 'x');
    });
});

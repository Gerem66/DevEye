import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { unlockSession } from '@/crypto/deviceKeys';
import { cryptoProvider } from '@/crypto/provider';
import { enablePasswordEncryption, prepareRecoveryCode, type AccountConnection } from './account';
import { derive, fakeAccount, proofs, type FakeAccount } from './account.fake';
import { createKeyAgent, type HandOffChannel, type KeyAgent } from './keyAgent';
import type { KeyConnection, Keyring } from './ring';

const conn = (account: FakeAccount): AccountConnection & KeyConnection =>
    account as unknown as AccountConnection & KeyConnection;

/** Le canal du navigateur, de papier : chaque onglet entend les autres, jamais lui-même. */
function tabs(): () => HandOffChannel {
    const members: ((event: { data: unknown }) => void)[][] = [];
    return () => {
        const mine: ((event: { data: unknown }) => void)[] = [];
        members.push(mine);
        return {
            postMessage(message) {
                for (const other of members) {
                    if (other !== mine) for (const listener of other) setTimeout(() => listener({ data: message }), 0);
                }
            },
            addEventListener: (_type, listener) => void mine.push(listener)
        };
    };
}

interface Tab {
    agent: KeyAgent;
    prompts: number;
    singleUse: boolean;
    active: number | null;
}

/** Un onglet sur ce compte. À l'invite, il saisit `password` : `null` annule. */
function tab(account: FakeAccount, channel: HandOffChannel | null, password: string | null = account.password): Tab {
    const state: Tab = {
        prompts: 0,
        singleUse: false,
        active: null,
        agent: createKeyAgent({
            provider: cryptoProvider,
            connectionFor: (instanceId) => (instanceId === null ? conn(account) : null),
            activeInstance: () => state.active,
            singleUse: () => state.singleUse,
            promptPassword: async () => {
                state.prompts += 1;
                if (password === null) throw Object.assign(new Error('cancelled'), { code: 'locked' });
                const keys = await unlockSession(conn(account), password, derive);
                if (keys) await state.agent.adopt(null, keys.kek);
            },
            channel,
            handOffWaitMs: 20
        })
    };
    return state;
}

async function encrypted(): Promise<FakeAccount> {
    const account = fakeAccount();
    await enablePasswordEncryption(conn(account), account.password, true, derive, proofs);
    return account;
}

describe('l’agent de clés', () => {
    it('ouvre sans rien demander les clés que le serveur garde', async () => {
        const account = fakeAccount();
        const one = tab(account, null);
        const ring = await one.agent.keyring();
        assert.deepEqual([ring.held, one.prompts, one.agent.held(null)?.source], [true, 0, 'server']);
        // Le trousseau est gardé : la seconde demande ne relit rien, et ce que l'onglet
        // en montre reste le même objet, sans quoi un écran qui s'y abonne tournerait en rond.
        const reads = account.sent.length;
        assert.equal(await one.agent.keyring(), ring);
        assert.equal(account.sent.length, reads);
        assert.equal(one.agent.held(null), one.agent.held(null));
    });

    it('redemande le mot de passe à un onglet seul, une fois pour toutes les demandes', async () => {
        const account = await encrypted();
        const one = tab(account, tabs()());
        const [first, second] = await Promise.all([one.agent.keyring(), one.agent.keyring()]);
        assert.equal(first, second);
        assert.deepEqual([first.held, one.prompts, one.agent.held(null)?.source], [false, 1, 'password']);
    });

    it('reçoit la clé d’un autre onglet de la session, sans invite', async () => {
        const account = await encrypted();
        const open = tabs();
        const [one, two] = [tab(account, open()), tab(account, open())];
        const mine = await one.agent.keyring();

        const theirs = await two.agent.keyring();
        assert.deepEqual([two.prompts, two.agent.held(null)?.source], [0, 'tab']);
        assert.deepEqual([theirs.current, theirs.keys.size], [mine.current, mine.keys.size]);
        // Rien de ce passage n'est allé au serveur : il n'a vu que des lectures de clés emballées.
        assert.ok(account.sent.every(([command]) => command !== 'clientKeys.create'));
    });

    it('ne garde pas la clé d’un onglet resté sur un autre mot de passe', async () => {
        const account = await encrypted();
        const open = tabs();
        const [stale, fresh] = [tab(account, open()), tab(account, open())];
        await stale.agent.keyring();
        // Le compte change de sel sous l'onglet resté ouvert : sa clé n'ouvre plus rien.
        account.keys.length = 0;
        account.wrap = null;
        await enablePasswordEncryption(conn(account), account.password, false, derive, proofs);

        const ring = await fresh.agent.keyring();
        assert.deepEqual([fresh.prompts, fresh.agent.held(null)?.source, ring.held], [1, 'password', false]);
    });

    it('remplace la paire de clés que le mot de passe n’ouvre plus, et le dit à qui attend des clés', async () => {
        const account = await encrypted();
        const one = tab(account, null);
        await one.agent.keyring();
        const other = fakeAccount(8);
        await enablePasswordEncryption(conn(other), other.password, false, derive, proofs);
        account.identity = { ...account.identity!, wrapped: other.identity!.wrapped };
        await one.agent.refresh(null);
        assert.equal(one.agent.held(null)?.ring.identityUnreadable, true);

        const adopted: Keyring[] = [];
        one.agent.onAdopt((_instanceId, ring) => void adopted.push(ring));
        const ring = await one.agent.replaceIdentity();
        assert.ok(ring.identity);
        assert.equal(one.agent.held(null)?.ring, ring);
        assert.deepEqual(adopted, [ring]);
        assert.equal(one.prompts, 1);
    });

    it('la remplace aussi pour le compte qui redonne son mot de passe à chaque action, sans rien en garder', async () => {
        const account = await encrypted();
        const other = fakeAccount(8);
        await enablePasswordEncryption(conn(other), other.password, false, derive, proofs);
        account.identity = { ...account.identity!, wrapped: other.identity!.wrapped };
        const one = tab(account, null);
        one.singleUse = true;

        const ring = await one.agent.replaceIdentity();
        assert.ok(ring.identity);
        assert.deepEqual([one.prompts, one.agent.held(null)], [1, null]);
    });

    it('ne remplace rien pour un compte dont le serveur garde les clés, ni quand l’invite est refermée', async () => {
        const account = fakeAccount();
        const one = tab(account, null);
        await one.agent.keyring();
        await assert.rejects(one.agent.replaceIdentity(), /pas de paire de clés/);

        const closed = tab(await encrypted(), null, null);
        await assert.rejects(
            closed.agent.replaceIdentity(),
            (e: unknown) => (e as { code?: unknown }).code === 'locked'
        );
        assert.ok(account.sent.every(([command]) => command !== 'identity.replace'));
    });

    it('lâche tout au verrouillage : l’onglet n’a plus rien à passer', async () => {
        const account = await encrypted();
        const open = tabs();
        const [one, two] = [tab(account, open()), tab(account, open(), null)];
        await one.agent.keyring();
        one.agent.forget(null);
        assert.equal(one.agent.held(null), null);

        await assert.rejects(two.agent.keyring(), { code: 'locked' });
        assert.equal(two.prompts, 1);
    });

    it('redemande le mot de passe à un onglet qui tient déjà ses clés, pour ce qui exige sa preuve', async () => {
        const account = await encrypted();
        const one = tab(account, null);
        const first = await one.agent.keyring();
        assert.equal(one.prompts, 1);

        const again = await one.agent.reask();
        assert.equal(one.prompts, 2);
        assert.equal(again.current, first.current);
        assert.equal(one.agent.held(null)?.ring, again);

        // « À chaque action » : la saisie rend ses clés, et l'onglet n'en garde rien pour la demande suivante.
        const each = tab(account, null);
        each.singleUse = true;
        assert.equal((await each.agent.reask()).current, first.current);
        assert.equal(each.agent.held(null), null);
        await each.agent.keyring();
        assert.equal(each.prompts, 2);

        const closed = tab(account, null, null);
        await assert.rejects(closed.agent.reask(), (e: unknown) => (e as { code?: unknown }).code === 'locked');
    });

    it('ne garde rien pour qui redemande son mot de passe à chaque action', async () => {
        const account = await encrypted();
        const open = tabs();
        const [one, two] = [tab(account, open()), tab(account, open())];
        one.singleUse = true;
        two.singleUse = true;

        const ring = await one.agent.keyring();
        assert.equal(ring.held, false);
        assert.equal(one.agent.held(null), null);
        // Ni pour lui à la demande suivante, ni pour un autre onglet.
        await one.agent.keyring();
        await two.agent.keyring();
        assert.deepEqual([one.prompts, two.prompts], [2, 1]);
    });

    it('tient les clés par instance, et dit qu’une instance fermée ne s’ouvre pas', async () => {
        const account = await encrypted();
        const one = tab(account, null);
        await one.agent.keyring();
        one.active = 4;
        await assert.rejects(one.agent.keyring(), /déconnectée/);
        one.active = null;
        assert.equal(one.prompts, 1);
        assert.ok(one.agent.held(null));
        one.agent.forget();
        assert.equal(one.agent.held(null), null);
    });

    it('relit ses clés après un geste qui les a changées, sans rien redemander', async () => {
        const account = fakeAccount();
        await enablePasswordEncryption(conn(account), account.password, false, derive, proofs);
        const one = tab(account, null);
        assert.equal((await one.agent.keyring()).uncovered, true);

        // Un code de récupération vient d'être posé : chaque clé a désormais sa copie.
        const own = await unlockSession(conn(account), account.password, derive);
        await (await prepareRecoveryCode(conn(account), own!, derive)).commit();
        await one.agent.refresh(null);

        assert.deepEqual(
            [one.agent.held(null)?.ring.uncovered, one.agent.held(null)?.source, one.prompts],
            [false, 'password', 1]
        );
    });

    it('lâche à la relecture une clé qui n’ouvre plus rien, et ne relit rien pour un onglet vide', async () => {
        const account = await encrypted();
        const one = tab(account, null);
        await one.agent.refresh(null);
        assert.equal(account.sent.filter(([command]) => command === 'clientKeys.mine').length, 1);

        await one.agent.keyring();
        account.keys.length = 0;
        account.wrap = null;
        await enablePasswordEncryption(conn(account), account.password, false, derive, proofs);
        await one.agent.refresh(null);
        assert.equal(one.agent.held(null), null);
    });

    it('remet le trousseau ouvert par un mot de passe à qui l’attend, même sans le garder', async () => {
        const account = await encrypted();
        const one = tab(account, null);
        const seen: (number | null)[] = [];
        const off = one.agent.onAdopt((instanceId, ring) => seen.push(instanceId, ring.current));

        const ring = await one.agent.keyring();
        assert.deepEqual(seen, [null, ring.current]);

        one.agent.forget(null);
        one.singleUse = true;
        await one.agent.keyring();
        assert.equal(seen.length, 4);

        off();
        await one.agent.keyring();
        assert.equal(seen.length, 4);
        // Des clés que le serveur garde ne s'adoptent pas : rien ne les a ouvertes.
        const held = tab(fakeAccount(), null);
        let adopted = 0;
        held.agent.onAdopt(() => (adopted += 1));
        await held.agent.keyring();
        assert.equal(adopted, 0);
    });

    it('prévient ses abonnés quand il prend ou lâche des clés', async () => {
        const account = fakeAccount();
        const one = tab(account, null);
        let changes = 0;
        const off = one.agent.subscribe(() => (changes += 1));
        await one.agent.keyring();
        one.agent.forget(null);
        off();
        await one.agent.keyring();
        assert.equal(changes, 2);
    });
});

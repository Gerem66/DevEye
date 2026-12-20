import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cellCipher } from '@deveye/types/crypto';

import { cryptoProvider } from '@/crypto/provider';
import { ClientKeyUnavailableError, createCipherSource, type CipherDeps, type CipherSource } from './cipher';
import { distributeMemberKeys, enableMemberKeys, openFeatureKeys } from './memberKeys';
import { fakeSpace, type FakeSpace } from './memberKeys.fake';
import type { Keyring } from './ring';

const provider = await cryptoProvider();

const OWNER = 1;
const WRITER = 2;
const READER = 3;

/** Un espace partagé : son propriétaire, un membre qui écrit au coffre, un qui le lit. */
async function space(): Promise<FakeSpace> {
    const s = await fakeSpace(provider);
    await s.join(OWNER, 'write');
    await s.join(WRITER, 'write');
    await s.join(READER, 'read');
    return s;
}

interface Tab {
    source: CipherSource;
    /** Ce que l'onglet tient : `null` tant que le mot de passe n'a pas été donné. */
    ring: Keyring | null;
    /** Le mot de passe ouvre ce trousseau ; `null` : l'invite est refermée. */
    opens: Keyring | null;
    prompts: number;
    passwordEncryption: boolean;
    changed: (string | null)[];
    emitted: number;
}

/** L'onglet d'un membre, assis dans l'espace. `unlocked` : il a déjà donné son mot de passe. */
function tab(s: FakeSpace, userId: number, unlocked = true): Tab {
    const state: Tab = {
        ring: unlocked ? s.ring(userId) : null,
        opens: s.ring(userId),
        prompts: 0,
        passwordEncryption: true,
        changed: [],
        emitted: 0,
        source: null as unknown as CipherSource
    };
    state.source = createCipherSource({
        provider: cryptoProvider,
        agent: {
            keyring: async () => {
                if (state.ring) return state.ring;
                state.prompts += 1;
                if (!state.opens) throw new Error('invite refermée');
                state.ring = state.opens;
                return state.ring;
            },
            peek: async () => state.ring,
            workspaceKeyring: async () => s.escrow,
            refresh: async () => undefined,
            held: () => (state.ring ? { ring: state.ring, source: 'password' } : null)
        },
        activeInstance: () => null,
        activeWorkspace: () => ({ id: s.workspaceId, kind: 'shared' }),
        connectionFor: () => s.conn(userId) as ReturnType<CipherDeps['connectionFor']>,
        recoveryLags: async () => false,
        sealable: (feature) => feature === s.feature,
        passwordEncryption: () => state.passwordEncryption,
        changed: (feature) => void state.changed.push(feature)
    });
    state.source.subscribe(() => void (state.emitted += 1));
    return state;
}

/** Le propriétaire passe le coffre de bout en bout, comme le fait l'onglet Chiffrement. */
const enable = (s: FakeSpace): Promise<void> =>
    enableMemberKeys(provider, s.conn(OWNER), s.ring(OWNER), {
        workspaceId: s.workspaceId,
        feature: s.feature,
        kid: 2
    });

/** Laisse finir ce qu'un onglet a lancé sans qu'on l'attende. */
const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

const count = (s: FakeSpace, userId: number, command: string): number =>
    s.sent.filter(([by, sent]) => by === userId && sent === command).length;

describe('un coffre d’espace partagé qui n’est pas chiffré de bout en bout', () => {
    it('reste sous la clé que le serveur garde, et ne relit les clés des membres que pour ce qui peut l’être', async () => {
        const s = await space();
        const t = tab(s, WRITER);

        const cipher = await t.source.cipher('password', 'workspace');
        assert.match(await cipher.seal('secret', 'entry'), /^S1\.1\./);
        assert.equal(cipher.protection, 'escrowed');
        assert.deepEqual((await t.source.look('password', 'workspace')).status, {
            state: 'ready',
            protection: 'escrowed',
            kid: 1,
            rotating: false
        });
        assert.equal(count(s, WRITER, 'memberKeys.mine'), 1);

        await t.source.cipher('notes', 'workspace');
        assert.equal(count(s, WRITER, 'memberKeys.mine'), 1);
        assert.equal(t.prompts, 0);
    });
});

describe('un coffre chiffré de bout en bout', () => {
    it('scelle sous la clé des membres, et y amène ce qui était sous celle du serveur', async () => {
        const s = await space();
        const before = cellCipher(provider, 'password', s.escrow);
        s.cells.push(
            { ref: 'a', label: 'entry', legacy: null, sealed: await before.seal('sous la clé de l’espace', 'entry') },
            { ref: 'b', label: 'entry', legacy: 'd’avant l’étage', sealed: null }
        );
        await enable(s);
        const t = tab(s, OWNER);

        // Sans rien demander : ce qui attend part en conversion, et le chiffre le dit tant que ce n'est pas fini.
        const first = await t.source.look('password', 'workspace');
        assert.deepEqual(first.status, { state: 'ready', protection: 'escrowed', kid: 2, rotating: true });
        await settled();
        assert.deepEqual(t.changed, ['password']);

        const cipher = await t.source.cipher('password', 'workspace');
        assert.equal(cipher.protection, 'endToEnd');
        assert.match(await cipher.seal('nouveau', 'entry'), /^S1\.2\./);
        assert.deepEqual(
            s.cells.map((c) => [c.legacy, c.sealed?.slice(0, 5)]),
            [
                [null, 'S1.2.'],
                [null, 'S1.2.']
            ]
        );
        assert.equal(await cipher.open(s.cells[0].sealed ?? '', 'entry'), 'sous la clé de l’espace');
        assert.equal(await cipher.open(s.cells[1].sealed ?? '', 'entry'), 'd’avant l’étage');
        // La clé que le serveur garde n'ouvre rien de ce qui est passé.
        assert.equal(await before.tryOpen(s.cells[0].sealed ?? '', 'entry'), null);
        assert.equal(count(s, OWNER, 'memberKeys.stale'), 1);
    });

    it('attend la conversion avant de rendre le chiffre à un module', async () => {
        const s = await space();
        s.cells.push({ ref: 'b', label: 'entry', legacy: 'd’avant l’étage', sealed: null });
        await enable(s);
        const t = tab(s, OWNER);

        const cipher = await t.source.cipher('password', 'workspace');
        assert.equal(cipher.protection, 'endToEnd');
        assert.equal(await cipher.open(s.cells[0].sealed ?? '', 'entry'), 'd’avant l’étage');
    });

    it('fait attendre le membre qui n’a pas encore la clé, puis lui ouvre dès qu’un détenteur déverrouille', async () => {
        const s = await space();
        await enable(s);
        const owner = tab(s, OWNER, false);
        const sealed = await (await owner.source.cipher('password', 'workspace')).seal('du propriétaire', 'entry');
        assert.equal(owner.prompts, 1);

        const member = tab(s, WRITER);
        const waiting = { state: 'waiting', since: 1_700_000_000, holders: [OWNER] } as const;
        assert.deepEqual(await member.source.look('password', 'workspace'), { status: waiting, cipher: null });
        assert.equal(await member.source.peek('password', 'workspace'), null);
        await assert.rejects(
            member.source.cipher('password', 'workspace'),
            (e: unknown) => e instanceof ClientKeyUnavailableError && e.status.state === 'waiting'
        );

        // Le propriétaire vient de donner son mot de passe : son onglet transmet.
        owner.source.adopted(null, s.ring(OWNER));
        await settled();
        assert.deepEqual([...(s.sealed?.copies.keys() ?? [])], [OWNER, WRITER, READER]);
        assert.deepEqual(owner.changed, [null]);

        // L'onglet du membre l'apprend du serveur.
        member.source.workspaceChanged();
        const cipher = await member.source.cipher('password', 'workspace');
        assert.equal(cipher.protection, 'endToEnd');
        assert.equal(await cipher.open(sealed, 'entry'), 'du propriétaire');
        assert.ok(member.emitted > 0);
    });

    it('transmet aussi quand l’espace change sous un onglet déjà déverrouillé, et rien tant qu’il est verrouillé', async () => {
        const s = await space();
        await enable(s);
        const locked = tab(s, OWNER, false);
        locked.source.workspaceChanged();
        await settled();
        assert.equal(count(s, OWNER, 'memberKeys.pending'), 0);

        const owner = tab(s, OWNER);
        owner.source.workspaceChanged();
        await settled();
        assert.equal(s.sealed?.copies.size, 3);
        // Plus personne n'attend : la passe suivante ne range rien.
        owner.source.workspaceChanged();
        await settled();
        assert.equal(count(s, OWNER, 'memberKeys.grant'), 1);
    });

    it('dit au membre sans chiffrement par mot de passe qu’il ne peut pas recevoir la clé', async () => {
        const s = await space();
        await s.join(4, 'write', false);
        await enable(s);
        const t = tab(s, 4, false);
        t.passwordEncryption = false;

        const blocked = { state: 'blocked', reason: 'passwordEncryption' } as const;
        assert.deepEqual((await t.source.look('password', 'workspace')).status, blocked);
        await assert.rejects(
            t.source.cipher('password', 'workspace'),
            (e: unknown) => e instanceof ClientKeyUnavailableError && e.status.state === 'blocked'
        );
        assert.equal(t.prompts, 0);
    });

    it('demande son mot de passe au compte chiffré qui n’a pas encore sa paire de clés, puis le fait attendre', async () => {
        const s = await space();
        await s.join(4, 'write', false);
        await enable(s);
        const t = tab(s, 4, false);
        assert.deepEqual((await t.source.look('password', 'workspace')).status, { state: 'locked' });

        // Le mot de passe donné, l'appareil tire la paire qui manquait : le compte attend alors comme les autres.
        s.member(4).pair = await provider.x25519KeyPair();
        t.opens = s.ring(4);
        await assert.rejects(
            t.source.cipher('password', 'workspace'),
            (e: unknown) => e instanceof ClientKeyUnavailableError && e.status.state === 'waiting'
        );
        assert.equal(t.prompts, 1);

        await distributeMemberKeys(provider, s.conn(OWNER), s.ring(OWNER));
        t.source.workspaceChanged();
        assert.equal((await t.source.cipher('password', 'workspace')).protection, 'endToEnd');
        assert.equal(t.prompts, 1);
    });

    it('reste fermé à l’onglet qui n’a pas donné le mot de passe, sans rien demander de lui-même', async () => {
        const s = await space();
        await enable(s);
        const t = tab(s, OWNER, false);

        assert.deepEqual(await t.source.look('password', 'workspace'), { status: { state: 'locked' }, cipher: null });
        assert.equal(await t.source.peek('password', 'workspace'), null);
        assert.equal(t.prompts, 0);

        t.opens = null;
        await assert.rejects(t.source.cipher('password', 'workspace'), /invite refermée/);
    });

    it('laisse lire un membre qui ne peut pas écrire, sans retenter la conversion à chaque lecture', async () => {
        const s = await space();
        s.cells.push({
            ref: 'a',
            label: 'entry',
            legacy: null,
            sealed: await cellCipher(provider, 'password', s.escrow).seal('ancienne', 'entry')
        });
        await enable(s);
        await distributeMemberKeys(provider, s.conn(OWNER), s.ring(OWNER));
        const t = tab(s, READER);

        const cipher = await t.source.cipher('password', 'workspace');
        assert.equal(cipher.protection, 'escrowed');
        assert.equal(await cipher.open(s.cells[0].sealed ?? '', 'entry'), 'ancienne');
        await t.source.cipher('password', 'workspace');
        await t.source.look('password', 'workspace');
        assert.equal(count(s, READER, 'memberKeys.stale'), 1);
        assert.deepEqual(t.changed, []);
    });

    it('dit la clé perdue quand plus personne ne la détient, ou quand l’exemplaire n’est pas pour cette paire', async () => {
        const s = await space();
        await enable(s);
        const lost = { state: 'blocked', reason: 'lost' } as const;

        // L'exemplaire du propriétaire a été scellé pour une paire qu'il n'a plus.
        s.member(OWNER).pair = await provider.x25519KeyPair();
        const owner = tab(s, OWNER);
        assert.deepEqual((await owner.source.look('password', 'workspace')).status, lost);

        s.sealed?.copies.clear();
        const member = tab(s, WRITER);
        assert.deepEqual((await member.source.look('password', 'workspace')).status, lost);
    });
});

describe('les clés que les membres se transmettent', () => {
    it('ne s’ouvrent que par la paire du compte pour qui elles sont scellées', async () => {
        const s = await space();
        await enable(s);
        await distributeMemberKeys(provider, s.conn(OWNER), s.ring(OWNER));
        const view = await s.conn(WRITER).send('memberKeys.mine', {});
        const [entry] = view.features;

        const mine = await openFeatureKeys(provider, s.ring(WRITER), WRITER, s.workspaceId, entry);
        assert.deepEqual([...mine.keys()], [2]);
        // Sous le nom d'un autre membre, dans un autre espace, ou par une autre paire : rien.
        assert.equal((await openFeatureKeys(provider, s.ring(WRITER), READER, s.workspaceId, entry)).size, 0);
        assert.equal((await openFeatureKeys(provider, s.ring(WRITER), WRITER, 10, entry)).size, 0);
        assert.equal((await openFeatureKeys(provider, s.ring(READER), WRITER, s.workspaceId, entry)).size, 0);
    });

    it('ne se transmettent pas depuis un compte sans paire de clés, ni par une session reverrouillée', async () => {
        const s = await space();
        await enable(s);
        assert.equal(await distributeMemberKeys(provider, s.conn(OWNER), { ...s.ring(OWNER), identity: null }), 0);
        assert.equal(count(s, OWNER, 'memberKeys.pending'), 0);

        s.member(OWNER).locked = true;
        assert.equal(await distributeMemberKeys(provider, s.conn(OWNER), s.ring(OWNER)), 0);
        assert.equal(s.sealed?.copies.size, 1);

        s.member(OWNER).locked = false;
        assert.equal(await distributeMemberKeys(provider, s.conn(OWNER), s.ring(OWNER)), 2);
    });

    it('ne s’activent pas sans paire de clés', async () => {
        const s = await space();
        await assert.rejects(
            enableMemberKeys(
                provider,
                s.conn(OWNER),
                { ...s.ring(OWNER), identity: null },
                { workspaceId: s.workspaceId, feature: s.feature, kid: 2 }
            ),
            /chiffrement par mot de passe/
        );
        assert.equal(s.sealed, null);
    });
});

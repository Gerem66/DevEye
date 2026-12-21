import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cellCipher, keyStanding } from '@deveye/types/crypto';

import { cryptoProvider } from '@/crypto/provider';
import { ClientKeyUnavailableError, createCipherSource, type CipherDeps, type CipherSource } from './cipher';
import {
    disableMemberKeys,
    distributeMemberKeys,
    enableMemberKeys,
    forgetMemberKeys,
    openFeatureKeys,
    renewSealedFeature,
    type AdmitKeys
} from './memberKeys';
import { fakeSpace, type FakeSpace } from './memberKeys.fake';
import { createKeyBook, type KeyBook } from './pins';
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

/** Le tri d'un appareil qui n'a encore retenu la clé de personne : tout le monde est servi. */
const admitAll: AdmitKeys = async (members) => [...members];

interface Tab {
    source: CipherSource;
    /** Ce que le compte retient des clés des autres. */
    book: KeyBook;
    /** Ce que l'onglet tient : `null` tant que le mot de passe n'a pas été donné. */
    ring: Keyring | null;
    /** Le mot de passe ouvre ce trousseau ; `null` : l'invite est refermée. */
    opens: Keyring | null;
    prompts: number;
    /** L'invite reste ouverte tant que cette promesse court. */
    asking: Promise<void> | null;
    passwordEncryption: boolean;
    changed: (string | null)[];
    emitted: number;
    /** L'heure de l'onglet, en millisecondes. */
    clock: number;
    /** Ce que l'onglet a remis à plus tard, avec son délai. */
    timers: { fn: () => void; ms: number }[];
    /** Un autre onglet du même navigateur travaille déjà sur la clé. */
    elsewhere: boolean;
    /** Le code de récupération du compte ne couvre pas encore sa paire de clés. */
    recoveryLags: boolean;
    /** Les fois où le code neuf a été proposé à noter. */
    covers: number;
}

/** L'onglet d'un membre, assis dans l'espace. `unlocked` : il a déjà donné son mot de passe. */
function tab(s: FakeSpace, userId: number, unlocked = true): Tab {
    const state: Tab = {
        ring: unlocked ? s.ring(userId) : null,
        opens: s.ring(userId),
        prompts: 0,
        asking: null,
        passwordEncryption: true,
        changed: [],
        emitted: 0,
        clock: 1_700_000_200_000,
        timers: [],
        elsewhere: false,
        recoveryLags: false,
        covers: 0,
        source: null as unknown as CipherSource,
        book: null as unknown as KeyBook
    };
    const keyring = async (): Promise<Keyring> => {
        if (state.ring) return state.ring;
        state.prompts += 1;
        await state.asking;
        if (!state.opens) throw new Error('invite refermée');
        state.ring = state.opens;
        return state.ring;
    };
    state.book = createKeyBook({
        provider: cryptoProvider,
        connectionFor: () => s.conn(userId),
        activeInstance: () => null,
        keyring,
        confirmed: (instanceId, ring) => state.source.adopted(instanceId, ring)
    });
    state.source = createCipherSource({
        provider: cryptoProvider,
        agent: {
            keyring,
            peek: async () => state.ring,
            workspaceKeyring: async () => s.escrow,
            rereadWorkspaces: () => undefined,
            refresh: async () => undefined,
            held: () => (state.ring ? { ring: state.ring, source: 'password' } : null)
        },
        activeInstance: () => null,
        activeWorkspace: () => ({ id: s.workspaceId, kind: 'shared' }),
        connectionFor: () => s.conn(userId) as ReturnType<CipherDeps['connectionFor']>,
        recoveryLags: async () => state.recoveryLags,
        coverRecovery: async (_instanceId, ring) => {
            state.covers += 1;
            state.recoveryLags = false;
            return ring;
        },
        sealable: (feature) => feature === s.feature,
        passwordEncryption: () => state.passwordEncryption,
        admit: (instanceId, ring, members) => state.book.admit(instanceId, ring, members),
        changed: (feature) => void state.changed.push(feature),
        exclusive: async (_name, run) => (state.elsewhere ? null : run()),
        now: () => state.clock,
        later: (fn, ms) => {
            const timer = { fn, ms };
            state.timers.push(timer);
            return () => void state.timers.splice(state.timers.indexOf(timer), 1);
        }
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

/** Attend qu'une passe lancée par un onglet ait abouti. */
async function until(reached: () => boolean): Promise<void> {
    for (let turn = 0; turn < 100 && !reached(); turn += 1) await settled();
    assert.ok(reached(), 'la passe n’a pas abouti');
}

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

        await distributeMemberKeys(provider, s.conn(OWNER), s.ring(OWNER), admitAll);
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

    it('reste fermé tant que le code de récupération du compte ne couvre pas sa paire de clés', async () => {
        const s = await space();
        await enable(s);
        const t = tab(s, OWNER);
        t.recoveryLags = true;

        // Sans rien demander : verrouillé, et aucune fenêtre ne s'ouvre.
        assert.deepEqual(await t.source.look('password', 'workspace'), { status: { state: 'locked' }, cipher: null });
        assert.equal(t.covers, 0);
        // Un coffre que le serveur garde ne dépend pas de la paire : il s'ouvre.
        assert.equal((await t.source.look('notes', 'workspace')).status.state, 'ready');

        // Le module qui demande le chiffre fait noter le code, puis le reçoit.
        const cipher = await t.source.cipher('password', 'workspace');
        assert.equal(t.covers, 1);
        assert.match(await cipher.seal('secret', 'entry'), /^S1\.2\./);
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
        await distributeMemberKeys(provider, s.conn(OWNER), s.ring(OWNER), admitAll);
        const t = tab(s, READER);

        const cipher = await t.source.cipher('password', 'workspace');
        assert.equal(cipher.protection, 'escrowed');
        assert.equal(await cipher.open(s.cells[0].sealed ?? '', 'entry'), 'ancienne');
        await t.source.look('password', 'workspace');
        // Resceller revient à qui peut écrire : son appareil ne demande pas le bail.
        assert.equal(count(s, READER, 'memberKeys.rotateBegin'), 0);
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

/** Un coffre passé de bout en bout, sa clé chez ses trois membres, une entrée scellée dessous. */
async function vault(): Promise<FakeSpace> {
    const s = await space();
    await enable(s);
    await distributeMemberKeys(provider, s.conn(OWNER), s.ring(OWNER), admitAll);
    const cipher = await tab(s, OWNER).source.cipher('password', 'workspace');
    s.cells.push({ ref: 'a', label: 'entry', legacy: null, sealed: await cipher.seal('du coffre', 'entry') });
    return s;
}

const sealedCell = (s: FakeSpace): string => s.cells[0].sealed ?? '';

describe('la clé d’un coffre dont un détenteur a perdu son droit', () => {
    it('se renouvelle dans le navigateur d’un détenteur, et ce que l’ancien membre tenait n’ouvre plus rien', async () => {
        const s = await vault();
        const former = await tab(s, READER).source.cipher('password', 'workspace');
        assert.equal(await former.open(sealedCell(s), 'entry'), 'du coffre');
        const open = tab(s, WRITER);
        await open.source.look('password', 'workspace');

        s.leave(READER);
        const owner = tab(s, OWNER);
        owner.source.workspaceChanged();
        await until(() => owner.changed.length > 0);

        assert.equal(s.sealed?.kid, 3);
        assert.deepEqual([...(s.sealed?.copies.keys() ?? [])], [OWNER, WRITER]);
        assert.deepEqual([s.sealed?.renewalDue, s.sealed?.retiring.size, s.lease], [null, 0, null]);
        assert.match(sealedCell(s), /^S1\.3\./);
        assert.equal(await former.tryOpen(sealedCell(s), 'entry'), null);
        assert.deepEqual(owner.changed, ['password']);

        // L'autre détenteur ouvre avec l'exemplaire scellé pour lui, sans rien avoir à faire.
        const writer = await tab(s, WRITER).source.cipher('password', 'workspace');
        assert.equal(await writer.open(sealedCell(s), 'entry'), 'du coffre');
        assert.match(await writer.seal('nouveau', 'entry'), /^S1\.3\./);
        assert.equal(writer.protection, 'endToEnd');
        assert.equal(count(s, WRITER, 'memberKeys.rotatePut'), 0);

        // Une vue restée ouverte chez lui relit ce qu'elle avait ouvert avec l'ancienne clé.
        open.source.workspaceChanged();
        await open.source.look('password', 'workspace');
        assert.deepEqual(open.changed, ['password']);
    });

    it('se renouvelle avant de rendre le chiffre au module qui le demande', async () => {
        const s = await vault();
        s.leave(READER);

        const cipher = await tab(s, WRITER).source.cipher('password', 'workspace');
        assert.match(await cipher.seal('nouveau', 'entry'), /^S1\.3\./);
        assert.equal(await cipher.open(sealedCell(s), 'entry'), 'du coffre');
        assert.equal(s.sealed?.retiring.size, 0);
    });

    it('rend la clé qui vaut au membre dont l’invite du mot de passe était restée ouverte pendant le renouvellement', async () => {
        const s = await vault();
        const late = tab(s, WRITER, false);
        let answer = (): void => undefined;
        late.asking = new Promise((resolve) => (answer = resolve));
        const asked = late.source.cipher('password', 'workspace');
        await until(() => late.prompts === 1);

        s.leave(READER);
        const owner = tab(s, OWNER);
        owner.source.workspaceChanged();
        await until(() => owner.changed.length > 0);

        answer();
        const cipher = await asked;
        assert.equal(await cipher.open(sealedCell(s), 'entry'), 'du coffre');
        assert.match(await cipher.seal('nouveau', 'entry'), /^S1\.3\./);
        assert.equal(count(s, WRITER, 'memberKeys.rotatePut'), 0);
    });

    it('n’est pas renouvelée par qui ne peut que lire, ni par une session reverrouillée', async () => {
        const s = await vault();
        s.leave(WRITER);

        const reader = tab(s, READER);
        reader.source.workspaceChanged();
        await reader.source.look('password', 'workspace');
        await settled();
        assert.equal(count(s, READER, 'memberKeys.rotateBegin'), 0);

        s.member(OWNER).locked = true;
        const owner = tab(s, OWNER);
        owner.source.workspaceChanged();
        await until(() => count(s, OWNER, 'memberKeys.rotateBegin') > 0);
        await settled();
        assert.deepEqual([s.sealed?.kid, s.sealed?.renewalDue === null, owner.changed.length], [2, false, 0]);
        // La même clé due ne se retente pas à chaque lecture, tant que la session n'a rien de neuf.
        await owner.source.look('password', 'workspace');
        await settled();
        assert.equal(count(s, OWNER, 'memberKeys.rotateBegin'), 1);

        // Le mot de passe redonné, l'onglet reprend.
        s.member(OWNER).locked = false;
        owner.source.adopted(null, s.ring(OWNER));
        await until(() => owner.changed.length > 0);
        assert.equal(s.sealed?.kid, 3);
    });

    it('attend l’appareil qui s’en charge déjà, et reprend quand son bail a couru sans qu’il finisse', async () => {
        const s = await vault();
        s.leave(READER);
        // L'appareil d'un autre détenteur a posé la clé suivante, puis son onglet s'est fermé.
        const first = await renewSealedFeature(provider, s.conn(WRITER), s.ring(WRITER), s, async () => null, admitAll);
        assert.deepEqual([first.renewed, first.done, first.stale], [true, false, 1]);
        assert.match(sealedCell(s), /^S1\.2\./);
        s.lease = { userId: WRITER, until: 1_700_000_260 };

        const owner = tab(s, OWNER);
        const look = await owner.source.look('password', 'workspace');
        assert.deepEqual(look.status, { state: 'ready', protection: 'endToEnd', kid: 3, rotating: true });
        owner.source.workspaceChanged();
        await settled();
        assert.equal(count(s, OWNER, 'memberKeys.rotateBegin'), 0);
        assert.deepEqual(
            owner.timers.map((t) => t.ms),
            [60_000]
        );

        // Le bail a couru : le serveur ne le tient plus pour personne.
        s.lease = null;
        owner.timers[0].fn();
        await until(() => owner.changed.length > 0);
        assert.match(sealedCell(s), /^S1\.3\./);
        assert.deepEqual([s.sealed?.retiring.size, s.lease], [0, null]);
        assert.equal(
            await (await owner.source.cipher('password', 'workspace')).open(sealedCell(s), 'entry'),
            'du coffre'
        );
    });

    it('laisse la main à l’appareil qui prend le bail au même moment, sans attendre moins de quinze secondes', async () => {
        const s = await vault();
        s.leave(READER);
        const owner = tab(s, OWNER);
        await owner.source.look('password', 'workspace');
        await until(() => owner.changed.length > 0);
        assert.equal(s.sealed?.kid, 3);

        // Un nouveau départ, et l'autre détenteur est déjà au travail quand cet onglet demande le bail.
        s.leave(WRITER);
        s.lease = { userId: WRITER, until: 1_700_000_201 };
        const busy = await renewSealedFeature(provider, s.conn(OWNER), s.ring(OWNER), s, async () => null, admitAll);
        assert.deepEqual(busy, { renewed: false, changed: false, done: false, stale: null, busyUntil: 1_700_000_201 });

        owner.source.workspaceChanged();
        await until(() => owner.timers.length > 0);
        assert.deepEqual(
            owner.timers.map((t) => t.ms),
            [15_000]
        );
        assert.equal(s.sealed?.kid, 3);
    });

    it('laisse faire l’autre onglet du même navigateur, et s’y met quand il a lâché', async () => {
        const s = await vault();
        s.leave(READER);
        const owner = tab(s, OWNER);
        owner.elsewhere = true;
        owner.source.workspaceChanged();
        await until(() => count(s, OWNER, 'memberKeys.pending') > 0);
        await settled();
        assert.equal(count(s, OWNER, 'memberKeys.rotateBegin'), 0);

        owner.elsewhere = false;
        owner.source.workspaceChanged();
        await until(() => owner.changed.length > 0);
        assert.equal(s.sealed?.kid, 3);
    });

    it('dit ce qu’il reste quand l’appareil n’ouvre pas tout, sans y revenir tant que rien ne change', async () => {
        const s = await vault();
        // Une cellule scellée sous une clé que personne ici ne détient plus.
        const stranger = cellCipher(provider, 'password', {
            current: 7,
            keys: new Map([[7, await provider.importAesKey(provider.randomBytes(32))]])
        });
        s.cells.push({ ref: 'z', label: 'entry', legacy: null, sealed: await stranger.seal('illisible', 'entry') });

        const owner = tab(s, OWNER);
        const cipher = await owner.source.cipher('password', 'workspace');
        assert.equal(cipher.protection, 'endToEnd');
        assert.deepEqual((await owner.source.look('password', 'workspace')).status, {
            state: 'ready',
            protection: 'endToEnd',
            kid: 2,
            rotating: true
        });
        await owner.source.cipher('password', 'workspace');
        assert.equal(count(s, OWNER, 'memberKeys.rotateBegin'), 1);
        assert.equal(s.lease, null);
        assert.match(s.cells[1].sealed ?? '', /^S1\.7\./);
    });
});

const refusedAs = (code: string) => (e: unknown) => (e as { code?: unknown } | null)?.code === code;

describe('une clé de compte qui change', () => {
    /** Le coffre partagé, et l'onglet du propriétaire, qui a déjà vu la clé de chacun. */
    async function seen() {
        const s = await vault();
        const owner = tab(s, OWNER);
        owner.source.adopted(null, s.ring(OWNER));
        await until(() => owner.book.pins()?.size === 2);
        return { s, owner };
    }
    const keyOf = (s: FakeSpace, userId: number): string => s.ring(userId).identity?.publicKey ?? '';
    const standing = (t: Tab, s: FakeSpace, userId: number) =>
        keyStanding(t.book.pins() ?? new Map(), userId, keyOf(s, userId));

    it('retient la clé de chacun la première fois qu’il la voit, sans rien demander', async () => {
        const { s, owner } = await seen();
        assert.deepEqual([standing(owner, s, WRITER), standing(owner, s, READER)], ['known', 'known']);
        // La liste est rangée une fois : la relire ne la réécrit pas.
        owner.source.workspaceChanged();
        await settled();
        assert.equal(count(s, OWNER, 'identity.pinsSet'), 1);
        // Le serveur n'en garde qu'un bloc scellé.
        assert.match(s.pins.get(OWNER)?.sealed ?? '', /^P1\./);
        assert.ok(!s.pins.get(OWNER)?.sealed.includes(keyOf(s, WRITER)));
    });

    it('ne reçoit rien tant que le détenteur ne l’a pas confirmée', async () => {
        const { s, owner } = await seen();
        // Mot de passe oublié, ou compte repris par un autre : une paire neuve, et plus d'exemplaire.
        await s.rekey(WRITER);
        const [asked, granted] = [count(s, OWNER, 'memberKeys.pending'), count(s, OWNER, 'memberKeys.grant')];
        owner.source.workspaceChanged();
        await until(() => count(s, OWNER, 'memberKeys.pending') > asked);
        await settled();
        assert.equal(s.sealed?.copies.has(WRITER), false);
        assert.equal(count(s, OWNER, 'memberKeys.grant'), granted);
        assert.equal(standing(owner, s, WRITER), 'changed');
        const waiting = await tab(s, WRITER).source.look('password', 'workspace');
        assert.equal(waiting.status.state, 'waiting');

        // Vérifié avec elle hors de DevEye : la clé part.
        await owner.book.confirm(WRITER, keyOf(s, WRITER));
        await until(() => s.sealed?.copies.has(WRITER) === true);
        assert.equal(standing(owner, s, WRITER), 'verified');
        const cipher = await tab(s, WRITER).source.cipher('password', 'workspace');
        assert.equal(await cipher.open(sealedCell(s), 'entry'), 'du coffre');
    });

    it('n’est pas servie non plus par un renouvellement', async () => {
        const { s, owner } = await seen();
        await s.rekey(WRITER);
        s.leave(READER);
        owner.source.workspaceChanged();
        await until(() => s.sealed?.kid === 3 && s.lease === null);
        assert.deepEqual([...(s.sealed?.copies.keys() ?? [])], [OWNER]);

        await owner.book.confirm(WRITER, keyOf(s, WRITER));
        await until(() => s.sealed?.copies.has(WRITER) === true);
        const cipher = await tab(s, WRITER).source.cipher('password', 'workspace');
        assert.match(await cipher.seal('nouveau', 'entry'), /^S1\.3\./);
    });
});

describe('un coffre dont les membres retirent le chiffrement de bout en bout', () => {
    it('repasse sous la clé de l’espace dans le navigateur d’un détenteur qui écrit, puis s’ouvre à tous', async () => {
        const s = await vault();
        await s.join(4, 'write');
        await disableMemberKeys(s.conn(OWNER), s);
        await assert.rejects(disableMemberKeys(s.conn(OWNER), s), refusedAs('conflict'));

        // Un lecteur relit avec la clé des membres, sans mener la passe ; qui attendait la clé attend encore.
        const reader = tab(s, READER);
        const during = await reader.source.look('password', 'workspace');
        assert.deepEqual(during.status, { state: 'ready', protection: 'escrowed', kid: 1, rotating: true });
        assert.equal(await during.cipher?.open(sealedCell(s), 'entry'), 'du coffre');
        await settled();
        assert.equal(count(s, READER, 'memberKeys.rotateBegin'), 0);
        const late = tab(s, 4);
        assert.equal((await late.source.look('password', 'workspace')).status.state, 'waiting');

        const owner = tab(s, OWNER);
        const cipher = await owner.source.cipher('password', 'workspace');
        assert.equal(s.sealed, null);
        assert.equal(count(s, OWNER, 'memberKeys.rotatePut'), 0);
        assert.match(sealedCell(s), /^S1\.1\./);
        assert.equal(cipher.protection, 'escrowed');
        assert.match(await cipher.seal('nouveau', 'entry'), /^S1\.1\./);
        assert.deepEqual(owner.changed, ['password']);
        // La clé que le serveur garde suffit de nouveau, pour qui n'avait jamais eu celle des membres aussi.
        assert.equal(await cellCipher(provider, 'password', s.escrow).open(sealedCell(s), 'entry'), 'du coffre');
        late.source.workspaceChanged();
        const opened = await late.source.cipher('password', 'workspace');
        assert.equal(await opened.open(sealedCell(s), 'entry'), 'du coffre');
        assert.deepEqual((await late.source.look('password', 'workspace')).status, {
            state: 'ready',
            protection: 'escrowed',
            kid: 1,
            rotating: false
        });
    });

    it('ne se demande pas sans détenir la clé, ni session verrouillée', async () => {
        const s = await space();
        await enable(s);
        await assert.rejects(disableMemberKeys(s.conn(WRITER), s), refusedAs('forbidden'));
        s.member(OWNER).locked = true;
        await assert.rejects(disableMemberKeys(s.conn(OWNER), s), refusedAs('locked'));
        assert.equal(s.sealed?.unsealing, false);
    });
});

describe('une clé que plus aucun membre ne détient', () => {
    it('s’abandonne : le coffre revient sous la clé de l’espace, et ce qu’elle scellait se dit perdu', async () => {
        const s = await vault();
        for (const userId of [OWNER, WRITER, READER]) await s.rekey(userId);
        const owner = tab(s, OWNER);
        assert.deepEqual((await owner.source.look('password', 'workspace')).status, {
            state: 'blocked',
            reason: 'lost'
        });

        assert.equal(await forgetMemberKeys(s.conn(OWNER), s), 1);
        owner.source.workspaceChanged();
        const cipher = await owner.source.cipher('password', 'workspace');
        assert.equal(cipher.protection, 'escrowed');
        assert.equal(cipher.isLost(sealedCell(s)), true);
        assert.equal(await cipher.tryOpen(sealedCell(s), 'entry'), null);
        const fresh = await cipher.seal('nouveau', 'entry');
        assert.match(fresh, /^S1\.1\./);
        assert.deepEqual([cipher.isLost(fresh), cipher.isLost('pas une cellule')], [false, false]);

        // Le rang de la clé abandonnée ne se redonne pas.
        await enableMemberKeys(provider, s.conn(OWNER), s.ring(OWNER), {
            workspaceId: s.workspaceId,
            feature: s.feature,
            kid: 3
        });
        assert.equal(s.sealed?.kid, 3);
    });

    it('ne s’abandonne pas tant qu’un membre la détient, même seul', async () => {
        const s = await vault();
        s.leave(WRITER);
        s.leave(READER);
        await assert.rejects(forgetMemberKeys(s.conn(OWNER), s), refusedAs('conflict'));
        assert.ok(s.sealed);
    });
});

describe('les clés que les membres se transmettent', () => {
    it('ne s’ouvrent que par la paire du compte pour qui elles sont scellées', async () => {
        const s = await space();
        await enable(s);
        await distributeMemberKeys(provider, s.conn(OWNER), s.ring(OWNER), admitAll);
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
        const none = await distributeMemberKeys(
            provider,
            s.conn(OWNER),
            { ...s.ring(OWNER), identity: null },
            admitAll
        );
        assert.deepEqual(none, { granted: 0, renewals: [] });
        assert.equal(count(s, OWNER, 'memberKeys.pending'), 0);

        s.member(OWNER).locked = true;
        assert.equal((await distributeMemberKeys(provider, s.conn(OWNER), s.ring(OWNER), admitAll)).granted, 0);
        assert.equal(s.sealed?.copies.size, 1);

        s.member(OWNER).locked = false;
        assert.deepEqual(await distributeMemberKeys(provider, s.conn(OWNER), s.ring(OWNER), admitAll), {
            granted: 2,
            renewals: []
        });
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

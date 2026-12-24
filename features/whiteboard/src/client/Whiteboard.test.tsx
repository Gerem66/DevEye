import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SecrecyStatus } from '@deveye/types';
import { isItemSealed, newItemKey, openItemKey, webCryptoProvider } from '@deveye/types/crypto';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { invalidate } from 'deveye-sdk-client';
import { fakeServer, liveCursorsOff, paperCell, readPaperCell, Refusal, ViewScope } from 'deveye-sdk-client/testing';

import { BOARD_KEY_CELL, type BoardSummary } from '../contracts/domain';
import { sealedBoardCodec } from '../contracts/sealedBoard';
import { manifest } from '../manifest';
import { clientEntry } from './index';
import Whiteboard from './Whiteboard';

/**
 * La grille ouvre elle-même le titre d'un tableau chiffré de bout en bout, avec
 * les clés que l'onglet tient, et n'envoie au serveur que du scellé. Ce qu'elle
 * ne peut pas lire, elle le dit, sans jamais montrer un titre vide.
 */

const server = fakeServer();
const boards = server.feature(manifest, clientEntry);

const ENCRYPTED: SecrecyStatus = {
    enabled: true,
    unlocked: true,
    recoveryEnabled: false,
    kdf: { scheme: 'legacy' },
    recovery: null,
    reAuthInterval: null,
    unlockedUntil: Date.now() + 60_000
};

const board = (id: number, over: Partial<BoardSummary> = {}): BoardSummary => ({
    id,
    title: '',
    createdAt: 1_700_000_000,
    updatedAt: 1_700_000_000,
    updatedBy: 1,
    byteSize: 1024,
    hasPreview: false,
    previewVersion: 0,
    foreign: false,
    theme: null,
    background: null,
    sealed: null,
    ...over
});

/**
 * Le sceau d'un tableau, tel qu'un navigateur l'a créé : sa clé en cellule de
 * papier, son titre sous elle. `holder` : le module dont les clés ouvrent la
 * cellule, pour une clé que cet onglet ne tient pas.
 */
async function sealOf(title: string, holder = 'whiteboard'): Promise<{ key: string; title: string; kid: number }> {
    const tier = { seal: async (plain: string, label: string) => paperCell(holder, label, plain) };
    const { cell, cipher } = await newItemKey(webCryptoProvider(), tier, BOARD_KEY_CELL);
    return { key: cell, title: await sealedBoardCodec(cipher, () => 'alias').sealTitle(title), kid: 1 };
}

async function mount(listed: BoardSummary[], opts: { encrypted?: boolean; sealable?: boolean; shared?: boolean } = {}) {
    boards.on('whiteboard.list', () => ({ boards: listed, usage: null, sealable: opts.sealable ?? true }));
    if (opts.encrypted) {
        server.on('secrecy.status', () => ({ status: ENCRYPTED }));
        server.ciphers.protection = 'zeroKnowledge';
    }
    server.workspace(opts.shared ? 'shared' : 'personal');
    await server.connect();
    render(
        <ViewScope id='whiteboard'>
            <Whiteboard closeFeature={() => undefined} />
        </ViewScope>
    );
}

test('dans un espace partagé, la liste mène au chiffrement des membres, qui ne parle que des tableaux chiffrés', async () => {
    server.on('memberKeys.status', () => ({
        sealed: null,
        members: [],
        canEnable: true,
        canRenew: false,
        canDisable: false,
        canForget: false,
        nextKid: 1
    }));
    server.on('identity.members', () => ({ members: [] }));
    await mount([], { shared: true });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Réglages' }));
    await screen.findByText(/ne protège ici que les tableaux chiffrés/);
    assert.ok(screen.getByRole('button', { name: 'Activer le chiffrement' }));
    assert.deepEqual(server.calls('memberKeys.status'), [{ feature: 'whiteboard' }]);
});

test('un espace personnel n’a pas de réglages à cette échelle : ses tableaux sont sous les clés du compte', async () => {
    await mount([]);
    await screen.findByText('Aucun tableau pour l’instant');
    assert.ok(!screen.queryByRole('button', { name: 'Réglages' }));
});

test('ouvre le titre d’un tableau chiffré avec les clés de l’onglet, et dit qui peut le lire', async () => {
    await mount([board(1, { sealed: await sealOf('Plan de table') }), board(2, { title: 'Budget' })], {
        encrypted: true
    });
    await screen.findByText('Plan de table');
    assert.ok(screen.getByText('Budget'));
    assert.equal(screen.getAllByText('Chiffré de bout en bout').length, 1);
});

test('sans chiffrement par mot de passe, dit que le serveur garde la clé et ne propose pas d’en créer', async () => {
    await mount([board(1, { sealed: await sealOf('Plan de table') })]);
    await screen.findByText('Plan de table');
    assert.ok(screen.getByText('Chiffré, clé gardée par le serveur'));
    assert.ok(!screen.queryByRole('button', { name: 'Nouveau tableau chiffré' }));
});

test('session verrouillée, ou clé que ce navigateur n’ouvre pas : le tableau est nommé sans son titre', async () => {
    const elsewhere = await sealOf('Titre scellé ailleurs', 'ailleurs');
    await mount([board(1, { sealed: { locked: true } }), board(2, { sealed: elsewhere })], { encrypted: true });
    await screen.findByText('Chiffré, session verrouillée');
    await screen.findByText('Ne s’ouvre pas dans ce navigateur');
    assert.equal(screen.getAllByText('Tableau chiffré').length, 2);
    assert.ok(!screen.queryByText('Titre scellé ailleurs'));
    assert.ok(!screen.queryByText('Sans titre'));
});

test('crée un tableau chiffré : le serveur ne reçoit que la cellule de sa clé et un titre scellé', async () => {
    await mount([], { encrypted: true });
    const create = await screen.findByRole('button', { name: 'Nouveau tableau chiffré' });
    const sent: unknown[] = [];
    boards.on('whiteboard.add', (input) => {
        sent.push(input);
        return { board: board(9, { sealed: input.sealed ? { ...input.sealed, kid: 1 } : null }) };
    });
    // L'éditeur s'ouvre sur le tableau créé : sa séance n'est pas l'objet de ce test.
    boards.on('whiteboard.join', () => {
        throw new Refusal('not_found');
    });
    boards.on('whiteboard.leave', () => ({}));
    await userEvent.setup().click(create);
    await screen.findByText('Ce tableau a été supprimé.');
    assert.equal(sent.length, 1);
    const input = sent[0] as { title: string; sealed: { key: string; title: string }; elements?: unknown };
    assert.equal(input.title, '');
    assert.equal(input.elements, undefined);
    assert.equal(isItemSealed(input.sealed.title), true);
    // La clé du tableau : trente-deux octets, que seule la cellule porte.
    assert.match(readPaperCell('whiteboard', BOARD_KEY_CELL, input.sealed.key) ?? '', /^[A-Za-z0-9_-]{43}$/);
});

test('là où le serveur l’interdit, rien ne propose un tableau chiffré', async () => {
    await mount([], { encrypted: true, sealable: false });
    await screen.findByRole('button', { name: 'Importer' });
    assert.ok(!screen.queryByRole('button', { name: 'Nouveau tableau chiffré' }));
});

test('duplique un tableau chiffré ici : le serveur ne reçoit qu’un double scellé sous une autre clé', async () => {
    const provider = webCryptoProvider();
    const tier = { seal: async (plain: string, label: string) => paperCell('whiteboard', label, plain) };
    const { cell, cipher } = await newItemKey(provider, tier, BOARD_KEY_CELL);
    const codec = sealedBoardCodec(cipher, () => 'alias');
    const sealed = { key: cell, title: await codec.sealTitle('Plan de table'), kid: 1 };
    const drawn = {
        id: 'a',
        type: 'text',
        version: 1,
        versionNonce: 10,
        isDeleted: false,
        index: 'a0',
        updated: 1_700_000_000_000,
        text: 'Texte que le serveur ne lit pas'
    };
    const envelope = await codec.sealElement(drawn);
    const vignette = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA';
    const shown = await codec.sealPreview(vignette);
    await mount([board(1, { sealed })], { encrypted: true });
    await screen.findByText('Plan de table');

    let seats = 0;
    boards.on('whiteboard.join', (input) => {
        // Sur le double : le siège de qui l'écrit, puis l'éditeur, dont la séance n'est pas l'objet de ce test.
        if (input.boardId !== 1 && (seats += 1) > 1) throw new Refusal('not_found');
        return {
            seq: 1,
            title: '',
            elements: input.boardId === 1 ? [envelope] : [],
            fileIds: [],
            peers: [],
            canWrite: true,
            appearance: { background: null, theme: null },
            overQuota: false,
            channel: null,
            sealed: { ...sealed, stale: false }
        };
    });
    boards.on('whiteboard.leave', () => ({}));
    boards.on('whiteboard.previews', () => ({ previews: [], sealed: [{ boardId: 1, preview: shown }] }));
    boards.on('whiteboard.setPreview', (input) => ({ boardId: input.boardId }));
    boards.on('whiteboard.add', (input) => ({
        board: board(9, { sealed: input.sealed ? { ...input.sealed, kid: 1 } : null })
    }));

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Actions sur « Plan de table »' }));
    await user.click(await screen.findByText('Dupliquer'));
    await screen.findByText('Ce tableau a été supprimé.');

    // Le serveur n'a pas à copier ce qu'il ne lit pas.
    assert.equal(boards.calls('whiteboard.duplicate').length, 0);
    const [input] = boards.calls('whiteboard.add');
    assert.ok(input?.sealed);
    assert.equal(input.title, '');
    assert.notEqual(input.sealed.key, cell);
    assert.equal(JSON.stringify(input).includes('Texte que le serveur'), false);

    const opened = sealedBoardCodec(
        await openItemKey(
            provider,
            { open: async (blob, label) => readPaperCell('whiteboard', label, blob) ?? '' },
            BOARD_KEY_CELL,
            input.sealed.key
        ),
        () => 'alias'
    );
    assert.equal(await opened.openTitle(input.sealed.title), 'Plan de table (copie)');
    assert.deepEqual(await opened.openElement(input.elements![0]!), drawn);
    // La vignette suit, rescellée elle aussi.
    const [carried] = boards.calls('whiteboard.setPreview');
    assert.equal(carried?.boardId, 9);
    assert.equal(carried?.dataURL, undefined);
    assert.equal(await opened.openPreview(carried?.sealed ?? ''), vignette);
    // Sous la clé de l'original, rien du double ne s'ouvre.
    assert.equal(await codec.openElement(input.elements![0]!), null);
    assert.equal(await codec.openPreview(carried?.sealed ?? ''), null);
});

test('un tableau chiffré ne laisse jamais partir les curseurs de la popup, un tableau ordinaire si', async () => {
    boards.on('whiteboard.join', () => {
        throw new Refusal('locked');
    });
    boards.on('whiteboard.leave', () => ({}));
    await mount([board(1, { sealed: await sealOf('Plan de table') }), board(2, { title: 'Croquis' })], {
        encrypted: true
    });
    assert.equal(liveCursorsOff('whiteboard'), false);

    const user = userEvent.setup();
    await user.click(await screen.findByText('Croquis'));
    await waitFor(() => assert.equal(boards.calls('whiteboard.join').length > 0, true));
    assert.equal(liveCursorsOff('whiteboard'), false);

    await user.click(screen.getByRole('button', { name: 'Tableaux' }));
    const before = boards.calls('whiteboard.join').length;
    // Dès l'ouverture, avant même que la séance réponde : rien ne dépend de son état.
    await user.click(await screen.findByText('Plan de table'));
    assert.equal(liveCursorsOff('whiteboard'), true);
    await waitFor(() => assert.equal(boards.calls('whiteboard.join').length > before, true));
    assert.equal(liveCursorsOff('whiteboard'), true);
});

test('en attente de la clé de l’espace : la carte le dit, et le tableau s’ouvre de lui-même quand un membre la confie', async () => {
    server.ciphers.unavailable = { state: 'waiting', since: 1_700_000_000, holders: [] };
    boards.on('whiteboard.join', () => {
        throw new Refusal('not_found');
    });
    boards.on('whiteboard.leave', () => ({}));
    await mount([board(1, { sealed: await sealOf('Plan de table') }), board(2, { title: 'Croquis' })], {
        encrypted: true
    });
    await screen.findByText('Chiffré, en attente de la clé');
    assert.ok(screen.getByText('Tableau chiffré'));
    assert.ok(!screen.queryByText('Plan de table'));
    // Rien de chiffré ne se crée ni ne se copie sans la clé.
    assert.ok(!screen.queryByRole('button', { name: 'Nouveau tableau chiffré' }));
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Actions sur « Tableau chiffré »' }));
    await screen.findByText('Supprimer');
    assert.ok(!screen.queryByText('Dupliquer'));
    await user.keyboard('{Escape}');

    // Un tableau ordinaire s'ouvre comme partout.
    await user.click(screen.getByText('Croquis'));
    await waitFor(() => assert.equal(boards.calls('whiteboard.join').length, 1));
    await user.click(await screen.findByRole('button', { name: 'Tableaux' }));

    // Le tableau chiffré dit ce qui manque, sans prendre de siège, et laisse revenir à la liste.
    await user.click(await screen.findByText('Tableau chiffré'));
    await screen.findByRole('heading', { name: 'En attente de la clé' });
    assert.ok(screen.getByRole('button', { name: 'Tableaux' }));
    assert.equal(boards.calls('whiteboard.join').length, 1);

    server.ciphers.unavailable = null;
    invalidate('memberKeys.mine');
    await waitFor(() => assert.equal(boards.calls('whiteboard.join').length, 2));
    assert.ok(!screen.queryByRole('heading', { name: 'En attente de la clé' }));
});

test('une clé qui ne peut pas être confiée à ce compte : la carte le dit, et le tableau dit pourquoi', async () => {
    server.ciphers.unavailable = { state: 'blocked', reason: 'passwordEncryption' };
    await mount([board(1, { sealed: await sealOf('Plan de table') })]);
    await screen.findByText('Chiffré, clé indisponible');
    const user = userEvent.setup();
    await user.click(screen.getByText('Tableau chiffré'));
    await screen.findByRole('heading', { name: 'Chiffrement par mot de passe requis' });
    assert.deepEqual(boards.calls('whiteboard.join'), []);
    await user.click(screen.getByRole('button', { name: 'Tableaux' }));
    await screen.findByText('Chiffré, clé indisponible');
});

test('ne propose pas de dupliquer un tableau que ce navigateur n’ouvre pas', async () => {
    await mount([board(1, { sealed: await sealOf('Titre scellé ailleurs', 'ailleurs') })], { encrypted: true });
    await screen.findByText('Ne s’ouvre pas dans ce navigateur');
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Actions sur « Tableau chiffré »' }));
    await screen.findByText('Supprimer');
    assert.ok(!screen.queryByText('Dupliquer'));
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { STALE_KEY_DETAILS, type SecrecyStatus } from '@deveye/types';
import { sealedKid } from '@deveye/types/crypto';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { fakeServer, paperCell, readPaperCell, Refusal } from 'deveye-sdk-client/testing';

import { ENTRY_CELL, type PasswordPayload } from '../contracts/domain';
import { manifest } from '../manifest';
import Password from './Password';

/**
 * L'écran du coffre ouvre et scelle lui-même : le serveur ne lui rend que des
 * cellules, et n'en reçoit pas d'autre. Ce que l'écran dit du serveur suit ce
 * que le chiffre en dit.
 */

const server = fakeServer();
const vault = server.feature(manifest);

const GITHUB: PasswordPayload = {
    category: 'Web',
    service: 'GitHub',
    email: 'camille@example.test',
    password: 's3cret-du-coffre',
    status: 'active'
};

const cell = (payload: PasswordPayload): string => paperCell('password', ENTRY_CELL, JSON.stringify(payload));

const ENCRYPTED: SecrecyStatus = {
    enabled: true,
    unlocked: true,
    recoveryEnabled: false,
    kdf: { scheme: 'legacy' },
    recovery: null,
    reAuthInterval: null,
    unlockedUntil: Date.now() + 60_000
};

async function mount(entries: { id: number; sealed: string | null }[], kind: 'personal' | 'shared' = 'personal') {
    vault.on('password.list', () => ({ entries }));
    server.workspace(kind);
    await server.connect();
    const closed: true[] = [];
    render(<Password closeFeature={() => closed.push(true)} />);
    return { closed };
}

test('ouvre les cellules pour lister, et ne montre pas le mot de passe', async () => {
    await mount([{ id: 1, sealed: cell(GITHUB) }]);
    await screen.findByText('GitHub');
    assert.ok(screen.getByText('camille@example.test'));
    assert.ok(!screen.queryByText(GITHUB.password));
    assert.ok(screen.getByText(/1 entrée enregistrée/));
    assert.ok(screen.getByText(/Le chiffrement par mot de passe n’est pas activé/));
});

test('révèle le mot de passe en rouvrant la cellule, sans rien redemander au serveur', async () => {
    await mount([{ id: 1, sealed: cell(GITHUB) }]);
    await screen.findByText('GitHub');
    await userEvent.setup().click(screen.getByTitle('Afficher'));
    await screen.findByText(GITHUB.password);
    assert.equal(vault.calls('password.list').length, 1);
    // Un chiffre par geste : la liste, puis l'affichage.
    assert.equal(server.ciphers.asked, 2);
});

test('enregistre une entrée scellée : le serveur ne reçoit que sa cellule', async () => {
    await mount([]);
    await screen.findByText('Aucun mot de passe trouvé');
    vault.on('password.add', () => ({ passwordId: 4 }));
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Ajouter' }));
    await user.type(await screen.findByPlaceholderText('Catégorie'), 'Web');
    await user.type(screen.getByPlaceholderText('Service'), 'GitHub');
    await user.type(screen.getByPlaceholderText("Nom d'utilisateur / Email"), 'camille@example.test');
    await user.type(screen.getByPlaceholderText('Mot de passe'), 's3cret-du-coffre');
    const [, submit] = screen.getAllByRole('button', { name: 'Ajouter' });
    await user.click(submit);

    await waitFor(() => assert.equal(vault.calls('password.add').length, 1));
    const [sent] = vault.calls('password.add');
    assert.deepEqual(Object.keys(sent), ['sealed']);
    assert.deepEqual(JSON.parse(readPaperCell('password', ENTRY_CELL, sent.sealed) ?? 'null'), GITHUB);
    await screen.findByText('GitHub');
    assert.ok(!screen.queryByText(GITHUB.password));
});

test('rescelle et renvoie une fois quand la clé du coffre a été renouvelée entre-temps', async () => {
    server.ciphers.protection = 'endToEnd';
    await mount([], 'shared');
    await screen.findByText('Aucun mot de passe trouvé');
    // Un autre détenteur vient de renouveler la clé : cet onglet scelle encore sous l'ancienne.
    server.ciphers.renewedTo = 2;
    vault.on('password.add', ({ sealed }) => {
        if (sealedKid(sealed) !== 2) throw new Refusal('conflict', 'Clé renouvelée', STALE_KEY_DETAILS);
        return { passwordId: 4 };
    });
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Ajouter' }));
    await user.type(await screen.findByPlaceholderText('Catégorie'), 'Web');
    await user.type(screen.getByPlaceholderText('Service'), 'GitHub');
    await user.type(screen.getByPlaceholderText("Nom d'utilisateur / Email"), 'camille@example.test');
    await user.type(screen.getByPlaceholderText('Mot de passe'), 's3cret-du-coffre');
    const [, submit] = screen.getAllByRole('button', { name: 'Ajouter' });
    await user.click(submit);

    await screen.findByText('GitHub');
    assert.deepEqual(
        vault.calls('password.add').map((sent) => sealedKid(sent.sealed)),
        [1, 2]
    );
    assert.ok(!screen.queryByText('Enregistrement impossible.'));
});

test('dit que le serveur ne peut pas lire le coffre, là où le chiffre le dit', async () => {
    server.on('secrecy.status', () => ({ status: ENCRYPTED }));
    server.ciphers.protection = 'zeroKnowledge';
    await mount([{ id: 1, sealed: cell(GITHUB) }]);
    await screen.findByText(/le serveur ne peut pas lire le\s+contenu de ce coffre/);
    assert.ok(screen.getByText('Chiffré dans votre navigateur'));
});

test('dans un espace partagé, dit que le serveur garde de quoi lire', async () => {
    await mount([{ id: 1, sealed: cell(GITHUB) }], 'shared');
    await screen.findByText(/Les membres de cet espace partagé accèdent au contenu de ce coffre/);
});

test('chiffré de bout en bout, le dit, et liste comme ailleurs', async () => {
    server.ciphers.protection = 'endToEnd';
    await mount([{ id: 1, sealed: cell(GITHUB) }], 'shared');
    await screen.findByText('GitHub');
    await screen.findByText(/seuls les membres qui détiennent la clé de ce coffre/);
});

test('ne liste rien tant qu’aucun membre n’a transmis la clé, et le dit à la place', async () => {
    server.ciphers.unavailable = { state: 'waiting', since: 1_700_000_000, holders: [2] };
    const { closed } = await mount([{ id: 1, sealed: cell(GITHUB) }], 'shared');
    await screen.findByRole('heading', { name: 'En attente de la clé' });
    assert.ok(!screen.queryByText('GitHub'));
    assert.deepEqual(vault.calls('password.list'), []);
    assert.equal(server.ciphers.asked, 0);
    assert.deepEqual(closed, []);
});

test('compte ce qui ne s’ouvre pas, sans le montrer', async () => {
    await mount([
        { id: 1, sealed: cell(GITHUB) },
        { id: 2, sealed: paperCell('password', 'autre', 'illisible ici') },
        { id: 3, sealed: null }
    ]);
    await screen.findByText('GitHub');
    assert.ok(screen.getByText(/1 entrée enregistrée/));
    assert.ok(screen.getByText(/1 entrée ne s’ouvre pas avec les clés de ce navigateur/));
    assert.ok(screen.getByText(/1 entrée attend encore d’être chiffrée par ce navigateur/));
});

test('retire les entrées dont la clé est perdue, sans rien déverrouiller', async () => {
    server.ciphers.lost = [3];
    vault.on('password.delete', ({ passwordId }) => ({ passwordId }));
    await mount([
        { id: 1, sealed: cell(GITHUB) },
        { id: 2, sealed: paperCell('password', ENTRY_CELL, JSON.stringify(GITHUB), 3) },
        { id: 5, sealed: paperCell('password', ENTRY_CELL, JSON.stringify(GITHUB), 3) }
    ]);
    await screen.findByText(/2 entrées ne s’ouvriront plus : leur clé est perdue/);
    assert.ok(screen.getByText(/1 entrée enregistrée/));
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Retirer' }));
    await screen.findByRole('heading', { name: 'Retirer 2 entrées illisibles ?' });
    const [, confirm] = screen.getAllByRole('button', { name: 'Retirer' });
    await user.click(confirm);
    await waitFor(() => assert.ok(!screen.queryByText(/ne s’ouvriront plus/)));
    assert.deepEqual(
        vault.calls('password.delete').map((sent) => sent.passwordId),
        [2, 5]
    );
    assert.ok(screen.getByText('GitHub'));
});

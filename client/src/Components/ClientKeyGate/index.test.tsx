import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MinimalUser } from '@deveye/types';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { invalidate } from '@/stores/invalidation';
import { onOpenViewRequest } from '@/stores/viewRequest';
import { syncWorkspacesFromServer } from '@/stores/workspace';
import { fakeServer } from '@/test/fakeServer';
import ClientKeyGate from './index';

const server = fakeServer();

const member = (id: number, username: string): MinimalUser => ({
    id,
    email: `${username.toLowerCase()}@example.test`,
    username,
    avatar: '',
    color: 'blue',
    lastSeen: 0,
    created: 0
});

/** Un espace partagé à deux membres, et la porte du coffre autour d'une vue. */
async function mount() {
    syncWorkspacesFromServer(
        [
            {
                id: 1,
                kind: 'shared',
                name: 'Atelier',
                logo: '',
                ownerUserId: 1,
                users: [member(1, 'Camille'), member(2, 'Sacha')],
                features: [],
                created: 0,
                planPaused: false,
                pausedMemberIds: []
            }
        ],
        1,
        { isOwner: false, capabilities: [], features: [], itemOverrides: [] }
    );
    await server.connect();
    render(
        <ClientKeyGate manifest={{ id: 'password' }} what='ce coffre'>
            <p>La liste du coffre</p>
        </ClientKeyGate>
    );
}

test('laisse passer quand l’onglet tient la clé, et quand il ne lui manque que le mot de passe', async () => {
    await mount();
    await screen.findByText('La liste du coffre');

    server.ciphers.held = false;
    invalidate('memberKeys.mine');
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(screen.getByText('La liste du coffre'));
});

test('à la place de la vue, dit qu’un membre doit transmettre la clé, et lesquels la détiennent', async () => {
    server.ciphers.unavailable = { state: 'waiting', since: 1_700_000_000, holders: [1, 99] };
    await mount();
    await screen.findByRole('heading', { name: 'En attente de la clé' });
    assert.ok(screen.getByText(/Un membre qui en\s+détient la clé doit vous la transmettre/));
    assert.ok(screen.getByText(/dès que l’un d’eux déverrouille sa session/));
    assert.ok(screen.getByText('Détient la clé : Camille.'));
    assert.ok(!screen.queryByText('La liste du coffre'));

    // La clé transmise, l'onglet l'apprend du serveur et la vue se monte.
    server.ciphers.unavailable = null;
    invalidate('memberKeys.mine');
    await screen.findByText('La liste du coffre');
});

test('dit au compte sans chiffrement par mot de passe pourquoi la clé ne peut pas lui être confiée', async () => {
    server.ciphers.unavailable = { state: 'blocked', reason: 'passwordEncryption' };
    const opened: string[] = [];
    const stop = onOpenViewRequest((view) => void opened.push(view));
    await mount();
    await screen.findByRole('heading', { name: 'Chiffrement par mot de passe requis' });
    assert.ok(screen.getByText(/le serveur garderait une copie de votre clé/));
    assert.ok(!screen.queryByText('La liste du coffre'));

    await userEvent.setup().click(screen.getByRole('button', { name: 'Ouvrir Sécurité' }));
    assert.deepEqual(opened, ['security']);
    stop();
});

test('dit la clé perdue, et le navigateur qui ne sait pas l’ouvrir', async () => {
    server.ciphers.unavailable = { state: 'blocked', reason: 'lost' };
    await mount();
    await screen.findByRole('heading', { name: 'Clé introuvable' });
    assert.ok(screen.getByText(/Si aucun autre membre ne la détient, son contenu est perdu/));
    assert.ok(screen.getByText(/un membre qui gère l’espace peut alors abandonner cette clé/));

    server.ciphers.unavailable = { state: 'blocked', reason: 'unsupported' };
    invalidate('memberKeys.mine');
    await waitFor(() => assert.ok(screen.getByRole('heading', { name: 'Navigateur non pris en charge' })));
});

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import type { CommandOutput, FeatureId, MinimalUser, User } from '@deveye/types';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { setCurrentUser } from '@/stores/currentUser';
import { syncWorkspacesFromServer } from '@/stores/workspace';
import { fakeServer, Refusal } from '@/test/fakeServer';
import MemberKeysSection from './MemberKeysSection';

const server = fakeServer();

type Status = CommandOutput<'memberKeys.status'>;

const member = (id: number, username: string): MinimalUser => ({
    id,
    email: `${username.toLowerCase()}@example.test`,
    username,
    avatar: '',
    color: 'blue',
    lastSeen: 0,
    created: 0
});

const PLAIN: Status = {
    sealed: null,
    members: [
        { userId: 1, standing: 'waiting' },
        { userId: 2, standing: 'waiting' },
        { userId: 3, standing: 'blocked' }
    ],
    canEnable: true,
    nextKid: 2
};

const SEALED: Status = {
    sealed: { kid: 2, enabledBy: 1, enabledAt: 1_764_000_000, renewalDue: null, stale: 0 },
    members: [
        { userId: 1, standing: 'holder' },
        { userId: 2, standing: 'waiting' },
        { userId: 3, standing: 'blocked' }
    ],
    canEnable: false,
    nextKid: 3
};

afterEach(() => setCurrentUser(null));

/** L'onglet Chiffrement du coffre, dans un espace partagé à trois membres, vu par Camille. */
async function mount(status: Status | (() => Status), activate?: (slot: unknown) => Promise<void>) {
    server.on('memberKeys.status', typeof status === 'function' ? status : () => status);
    setCurrentUser({ id: 1 } as User);
    syncWorkspacesFromServer(
        [
            {
                id: 1,
                kind: 'shared',
                name: 'Atelier',
                logo: '',
                ownerUserId: 1,
                users: [member(1, 'Camille'), member(2, 'Sacha'), member(3, 'Noa')],
                features: [],
                created: 0,
                planPaused: false,
                pausedMemberIds: []
            }
        ],
        1,
        { isOwner: true, capabilities: [], features: [], itemOverrides: [] }
    );
    await server.connect();
    render(<MemberKeysSection scope={{ kind: 'feature', feature: 'password' as FeatureId }} activate={activate} />);
}

test('dit qui garde la clé tant que rien n’est activé, et ne propose le geste qu’à qui peut le faire', async () => {
    await mount({ ...PLAIN, canEnable: false });
    await screen.findByText('Désactivé');
    assert.ok(screen.getByText(/L’activer demande de gérer l’espace et de pouvoir écrire dans Mots de passe/));
    assert.ok(!screen.queryByRole('button', { name: 'Chiffrer de bout en bout' }));
    assert.deepEqual(server.calls('memberKeys.status'), [{ feature: 'password' }]);
});

test('renvoie à Sécurité le compte qui n’est pas chiffré par mot de passe', async () => {
    await mount({ ...PLAIN, canEnable: false, members: [{ userId: 1, standing: 'blocked' }] });
    await screen.findByText(/votre compte doit d’abord être chiffré par mot de passe \(Sécurité\)/);
});

test('active après confirmation, sous le rang que le serveur annonce, puis fait passer ce qui existe', async () => {
    const user = userEvent.setup();
    const slots: unknown[] = [];
    let current = PLAIN;
    await mount(
        () => current,
        async (slot) => {
            slots.push(slot);
            current = SEALED;
        }
    );
    await user.click(await screen.findByRole('button', { name: 'Chiffrer de bout en bout' }));

    // La confirmation dit ce que le geste engage, avant de rien toucher.
    const dialog = await screen.findByRole('dialog');
    assert.ok(dialog.textContent?.includes('Seuls les membres dont le compte est chiffré par mot de passe'));
    assert.ok(dialog.textContent?.includes('son contenu sera perdu pour tout le monde'));
    assert.ok(dialog.textContent?.includes('ne se retire pas une fois activé'));
    assert.deepEqual(slots, []);

    await user.click(screen.getAllByRole('button', { name: 'Chiffrer de bout en bout' }).at(-1) as HTMLElement);
    await screen.findByText('Activé');
    assert.deepEqual(slots, [{ workspaceId: 1, feature: 'password', kid: 2 }]);
    // Le chiffre est demandé aussitôt : c'est lui qui rescelle ce qui existait.
    assert.equal(server.ciphers.asked, 1);
    assert.ok(screen.getByText(/Activé le .* par vous\./));
});

test('range les membres par état, et prévient tant qu’un seul détient la clé', async () => {
    await mount(SEALED);
    await screen.findByText('Détiennent la clé (1)');
    assert.ok(screen.getByText('En attente de la clé (1)'));
    assert.ok(screen.getByText('Ne peuvent pas la recevoir (1)'));
    assert.ok(screen.getByText('Camille'));
    assert.ok(screen.getByText('Sacha'));
    assert.ok(screen.getByText('Noa'));
    assert.ok(screen.getByText(/Vous êtes le seul membre à détenir la clé/));
    assert.ok(!screen.queryByRole('button', { name: 'Chiffrer de bout en bout' }));
});

test('dit ce qui attend encore de passer sous la clé, et la clé à renouveler', async () => {
    await mount({
        ...SEALED,
        sealed: { kid: 2, enabledBy: 2, enabledAt: 1_764_000_000, renewalDue: 1_764_086_400, stale: 3 },
        members: [
            { userId: 1, standing: 'holder' },
            { userId: 2, standing: 'holder' }
        ]
    });
    await screen.findByText('En cours');
    assert.ok(screen.getByText(/3 éléments attendent encore de passer sous la clé des membres/));
    assert.ok(screen.getByText(/un membre qui détenait cette clé n’a plus accès à Mots de passe/));
    assert.ok(screen.getByText(/par Sacha\./));
    assert.ok(!screen.queryByText(/le seul/));
});

test('dit le refus du serveur', async () => {
    const user = userEvent.setup();
    await mount(PLAIN, () =>
        Promise.reject(new Refusal('conflict', 'Cette fonctionnalité est déjà chiffrée de bout en bout'))
    );
    await user.click(await screen.findByRole('button', { name: 'Chiffrer de bout en bout' }));
    await user.click(screen.getAllByRole('button', { name: 'Chiffrer de bout en bout' }).at(-1) as HTMLElement);
    await waitFor(() => assert.ok(screen.getByText(/déjà chiffrée de bout en bout/)));
});

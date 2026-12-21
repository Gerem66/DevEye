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
    canRenew: false,
    nextKid: 2
};

const KEY: NonNullable<Status['sealed']> = {
    kid: 2,
    enabledBy: 1,
    enabledAt: 1_764_000_000,
    renewalDue: null,
    departed: [],
    renewed: null,
    renewing: null,
    stale: 0,
    escrowed: 0
};

const SEALED: Status = {
    sealed: KEY,
    members: [
        { userId: 1, standing: 'holder' },
        { userId: 2, standing: 'waiting' },
        { userId: 3, standing: 'blocked' }
    ],
    canEnable: false,
    canRenew: true,
    nextKid: 3
};

const BOTH_HOLD: Status['members'] = [
    { userId: 1, standing: 'holder' },
    { userId: 2, standing: 'holder' }
];

/** Noa détenait la clé et n'a plus accès au coffre. */
const DUE: Status = {
    ...SEALED,
    sealed: {
        ...KEY,
        renewalDue: 1_764_086_400,
        departed: [{ userId: 3, username: 'Noa', at: 1_764_086_400 }]
    },
    members: BOTH_HOLD
};

afterEach(() => setCurrentUser(null));

/** L'onglet Chiffrement du coffre, dans un espace partagé à trois membres, vu par Camille. */
async function mount(
    status: Status | (() => Status),
    activate?: (slot: unknown) => Promise<void>,
    renewalAdvice?: string
) {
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
    render(
        <MemberKeysSection
            scope={{ kind: 'feature', feature: 'password' as FeatureId }}
            activate={activate}
            renewalAdvice={renewalAdvice}
        />
    );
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

test('dit ce qui attend encore de passer sous la clé des membres, tant que le serveur sait le lire', async () => {
    await mount({ ...SEALED, sealed: { ...KEY, enabledBy: 2, stale: 3, escrowed: 2 }, members: BOTH_HOLD });
    await screen.findByText('En cours');
    assert.ok(screen.getByText(/3 éléments attendent encore de passer sous la clé des membres/));
    assert.ok(screen.getByText(/le serveur garde de quoi les lire/));
    assert.ok(screen.getByText(/par Sacha\./));
    assert.ok(!screen.queryByText(/le seul/));
    assert.ok(!screen.queryByText('Clé à renouveler'));
});

test('nomme qui a perdu l’accès, et laisse renouveler la clé à qui la détient et peut écrire', async () => {
    const user = userEvent.setup();
    let current = DUE;
    await mount(() => current);
    await screen.findByText('À renouveler');
    assert.ok(screen.getByText(/Noa n’a plus accès à Mots de passe et détenait cette clé/));
    assert.ok(screen.getByText(/Votre navigateur la renouvelle dès qu’il a votre mot de passe/));

    // Le chiffre demandé, c'est l'onglet qui tire la clé suivante et rescelle.
    current = {
        ...DUE,
        sealed: { ...KEY, kid: 3, renewed: { at: 1_764_172_800, departed: DUE.sealed?.departed ?? [] } }
    };
    await user.click(screen.getByRole('button', { name: 'Renouveler la clé' }));
    await screen.findByText('Activé');
    assert.equal(server.ciphers.asked, 1);
    assert.ok(!screen.queryByText('Clé à renouveler'));
    assert.ok(screen.getByText(/Clé renouvelée le .*\. Ce que Noa a déjà lu reste connu de cette personne\./));
});

test('ne propose pas le renouvellement à qui ne peut pas le faire, et dit quel appareil s’en charge', async () => {
    await mount({ ...DUE, canRenew: false });
    await screen.findByText(/dans le navigateur d’un membre qui la détient et peut écrire dans Mots de passe/);
    assert.ok(!screen.queryByRole('button', { name: 'Renouveler la clé' }));
});

test('dit que le navigateur d’un autre membre s’en occupe, sans proposer de s’en mêler', async () => {
    await mount({
        ...DUE,
        sealed: { ...KEY, ...DUE.sealed, renewing: { userId: 2, until: 1_764_086_700 }, stale: 4 }
    });
    await screen.findByText('Le navigateur de Sacha s’en occupe.');
    assert.ok(!screen.queryByRole('button', { name: 'Renouveler la clé' }));
    // Rien de ce qui attend n'est lisible du serveur : c'est l'ancienne clé qui l'ouvre.
    assert.ok(screen.getByText(/4 éléments attendent encore de passer sous la nouvelle clé/));
    assert.ok(screen.getByText(/l’ancienne clé les ouvre encore/));
});

test('la nouvelle clé posée, nomme le navigateur qui finit de passer le contenu dessous', async () => {
    await mount({
        ...SEALED,
        sealed: { ...KEY, kid: 3, renewing: { userId: 2, until: 1_764_086_700 }, stale: 3 },
        members: BOTH_HOLD
    });
    await screen.findByText(
        /3 éléments attendent encore de passer sous la nouvelle clé : le navigateur de Sacha s’en occupe\./
    );
    assert.ok(!screen.queryByText('Clé à renouveler'));
});

test('après un renouvellement, donne le conseil du module', async () => {
    await mount(
        { ...SEALED, sealed: { ...KEY, kid: 3, renewed: { at: 1_764_172_800, departed: DUE.sealed?.departed ?? [] } } },
        undefined,
        'changez les mots de passe qui comptent'
    );
    await screen.findByText(
        /Ce que Noa a déjà lu reste connu de cette personne : changez les mots de passe qui comptent\./
    );
});

test('après un renouvellement, dit ce que les anciens membres gardent, sans nommer un compte disparu', async () => {
    await mount({
        ...SEALED,
        sealed: {
            ...KEY,
            kid: 3,
            renewed: {
                at: 1_764_172_800,
                departed: [
                    { userId: null, username: null, at: 1_764_086_400 },
                    { userId: 3, username: 'Noa', at: 1_764_090_000 }
                ]
            }
        },
        members: BOTH_HOLD
    });
    await screen.findByText(/Ce qu’un ancien membre et Noa ont déjà lu reste connu de ces personnes\./);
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

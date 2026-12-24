import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import type { CommandOutput, FeatureId, MinimalUser, User } from '@deveye/types';
import { pinKey, toBase64Url } from '@deveye/types/crypto';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { setCurrentUser } from '@/stores/currentUser';
import { invalidate } from '@/stores/invalidation';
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
    canDisable: false,
    canForget: false,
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
    escrowed: 0,
    unsealing: null,
    stranded: []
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
    canDisable: true,
    canForget: false,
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

type Props = Parameters<typeof MemberKeysSection>[0];

/** La clé de compte que le serveur annonce pour Sacha, et celle que Camille retenait avant qu'elle change. */
const SACHA_KEY = toBase64Url(new Uint8Array(32).fill(1));
const SACHA_OLD_KEY = toBase64Url(new Uint8Array(32).fill(2));

/** L'onglet Chiffrement du coffre, dans un espace partagé à trois membres, vu par Camille. */
async function mount(status: Status | (() => Status), props: Partial<Omit<Props, 'scope'>> = {}) {
    server.on('memberKeys.status', typeof status === 'function' ? status : () => status);
    server.on('identity.members', () => ({ members: [{ userId: 2, publicKey: SACHA_KEY }] }));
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
    render(<MemberKeysSection scope={{ kind: 'feature', feature: 'password' as FeatureId }} {...props} />);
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
    await mount(() => current, {
        activate: async (slot) => {
            slots.push(slot);
            current = SEALED;
        }
    });
    await user.click(await screen.findByRole('button', { name: 'Chiffrer de bout en bout' }));

    // La confirmation dit ce que le geste engage, avant de rien toucher.
    const dialog = await screen.findByRole('dialog');
    assert.ok(dialog.textContent?.includes('Seuls les membres dont le compte est chiffré par mot de passe'));
    assert.ok(dialog.textContent?.includes('son contenu sera perdu pour tout le monde'));
    assert.ok(dialog.textContent?.includes('Vous pourrez le retirer plus tard'));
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
        { renewalAdvice: 'changez les mots de passe qui comptent' }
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
    await mount(PLAIN, {
        activate: () =>
            Promise.reject(new Refusal('conflict', 'Cette fonctionnalité est déjà chiffrée de bout en bout'))
    });
    await user.click(await screen.findByRole('button', { name: 'Chiffrer de bout en bout' }));
    await user.click(screen.getAllByRole('button', { name: 'Chiffrer de bout en bout' }).at(-1) as HTMLElement);
    await waitFor(() => assert.ok(screen.getByText(/déjà chiffrée de bout en bout/)));
});

/** Le carnet de papier de Camille : ce qu'elle retient des clés des autres. */
function paperBook(start = pinKey(new Map(), 2, SACHA_OLD_KEY, false)) {
    let pins = start;
    const listeners = new Set<() => void>();
    const confirmed: [number, string][] = [];
    return {
        confirmed,
        pins: () => pins,
        confirm: async (userId: number, publicKey: string) => {
            confirmed.push([userId, publicKey]);
            pins = pinKey(pins, userId, publicKey, true);
            for (const fn of listeners) fn();
        },
        subscribe: (fn: () => void) => {
            listeners.add(fn);
            return () => listeners.delete(fn);
        }
    };
}

test('prévient qu’un membre en attente a changé de clé, et ne dit plus rien une fois la clé confirmée', async () => {
    const user = userEvent.setup();
    const book = paperBook();
    await mount(SEALED, { book });
    const alert = await screen.findByRole('alert');
    assert.match(
        alert.textContent ?? '',
        /Clé changée\. La clé de compte de Sacha n’est plus celle que vous connaissiez/
    );

    await user.click(screen.getByRole('button', { name: 'J’ai vérifié avec Sacha' }));
    await waitFor(() => assert.ok(!screen.queryByRole('alert')));
    assert.deepEqual(book.confirmed, [[2, SACHA_KEY]]);
});

test('ne dit rien de la clé d’un membre en attente tant qu’elle est celle que le compte retenait', async () => {
    await mount(SEALED, { book: paperBook(pinKey(new Map(), 2, SACHA_KEY, false)) });
    await screen.findByText('En attente de la clé (1)');
    assert.ok(!screen.queryByRole('alert'));
    assert.ok(!screen.queryByRole('button', { name: /J’ai/ }));
});

test('retire le chiffrement après confirmation, et fait passer le contenu sous la clé de l’espace', async () => {
    const user = userEvent.setup();
    const places: unknown[] = [];
    let current: Status = { ...SEALED, members: BOTH_HOLD };
    await mount(() => current, {
        disable: async (place) => {
            places.push(place);
            current = PLAIN;
        }
    });
    await user.click(await screen.findByRole('button', { name: 'Retirer le chiffrement' }));

    const dialog = await screen.findByRole('dialog');
    assert.ok(dialog.textContent?.includes('le serveur pourra de nouveau le lire'));
    assert.ok(dialog.textContent?.includes('y compris ceux dont le compte n’est pas chiffré par mot de passe'));
    assert.deepEqual(places, []);

    await user.click(screen.getAllByRole('button', { name: 'Retirer le chiffrement' }).at(-1) as HTMLElement);
    await screen.findByText('Désactivé');
    assert.deepEqual(places, [{ workspaceId: 1, feature: 'password' }]);
    // Le chiffre est demandé aussitôt : c'est lui qui ramène le contenu sous la clé de l'espace.
    assert.equal(server.ciphers.asked, 1);
});

test('ne propose le retrait qu’à qui gère l’espace et détient la clé', async () => {
    await mount({ ...SEALED, canDisable: false });
    await screen.findByText('Activé');
    assert.ok(!screen.queryByRole('button', { name: 'Retirer le chiffrement' }));
});

test('dit le retrait en cours, ce qui reste à passer, et laisse le terminer à qui le peut', async () => {
    const user = userEvent.setup();
    let current: Status = {
        ...SEALED,
        sealed: { ...KEY, unsealing: 1_764_086_400, stale: 2, renewalDue: 1_764_000_000 },
        members: BOTH_HOLD,
        canDisable: false
    };
    await mount(() => current);
    await screen.findByText('Retrait en cours');
    assert.ok(
        screen.getByText(/Mots de passe repasse sous la clé que le serveur garde\. 2 éléments attendent encore\./)
    );
    assert.ok(screen.getByText(/seuls les membres qui détiennent la clé ouvrent Mots de passe/));
    // Une clé qui s'en va ne se renouvelle plus, et ne se retire pas deux fois.
    assert.ok(!screen.queryByText('Clé à renouveler'));
    assert.ok(!screen.queryByRole('button', { name: 'Retirer le chiffrement' }));

    current = PLAIN;
    await user.click(screen.getByRole('button', { name: 'Terminer le retrait' }));
    await screen.findByText('Désactivé');
    assert.equal(server.ciphers.asked, 1);
});

/** Le coffre scellé dont plus aucun membre ne détient la clé. */
const ORPHANED: Status = {
    ...SEALED,
    members: [
        { userId: 1, standing: 'waiting' },
        { userId: 2, standing: 'waiting' }
    ],
    canRenew: false,
    canDisable: false,
    canForget: true
};

test('dit la clé perdue quand plus personne ne la détient, et la laisse abandonner après confirmation', async () => {
    const user = userEvent.setup();
    const places: unknown[] = [];
    let current = ORPHANED;
    await mount(() => current, {
        forget: async (place) => {
            places.push(place);
            current = PLAIN;
            return 3;
        }
    });
    await screen.findByText('Clé perdue');
    assert.ok(screen.getByText(/Ceux qui la détenaient ont changé de clé de compte, ou n’ont plus de compte/));
    // Personne n'a de clé à transmettre : la promesse faite à ceux qui attendent ne s'affiche pas.
    assert.ok(!screen.queryByText(/Ils la reçoivent dès qu’un membre qui la détient/));

    await user.click(screen.getByRole('button', { name: 'Abandonner la clé' }));
    const dialog = await screen.findByRole('dialog');
    assert.ok(dialog.textContent?.includes('ne pourra plus jamais être ouvert'));
    assert.ok(dialog.textContent?.includes('Ce geste ne se défait pas'));
    assert.deepEqual(places, []);

    await user.click(screen.getAllByRole('button', { name: 'Abandonner la clé' }).at(-1) as HTMLElement);
    await screen.findByText('Désactivé');
    assert.deepEqual(places, [{ workspaceId: 1, feature: 'password' }]);
});

test('nomme le membre écarté qui détient encore la clé, et conseille de lui rendre l’accès', async () => {
    const user = userEvent.setup();
    await mount({
        ...ORPHANED,
        sealed: { ...KEY, stranded: [{ userId: 3, username: 'Noa' }] }
    });
    await screen.findByText(/Noa la détient encore, sans plus avoir accès à Mots de passe\. Rendez-lui cet accès/);
    await user.click(screen.getByRole('button', { name: 'Abandonner la clé' }));
    const dialog = await screen.findByRole('dialog');
    assert.ok(dialog.textContent?.includes('même si l’accès est rendu à Noa'));
});

test('ne laisse pas abandonner la clé à qui ne gère pas l’espace', async () => {
    await mount({ ...ORPHANED, canForget: false });
    await screen.findByText(/Abandonner la clé demande de gérer l’espace et de pouvoir écrire dans Mots de passe/);
    assert.ok(!screen.queryByRole('button', { name: 'Abandonner la clé' }));
});

/** Un module dont la clé ne protège qu'une partie de ce qu'il range : ses phrases ne parlent que d'elle. */
const PART = { covers: 'les tableaux chiffrés' };

test('une clé qui ne protège qu’une partie : dit laquelle, et que le reste ne change pas', async () => {
    const user = userEvent.setup();
    await mount(PLAIN, PART);
    await screen.findByText(/ne protège ici que les tableaux chiffrés/);
    assert.ok(screen.getByText(/Tant qu’il est désactivé, on ne peut pas en\s+créer dans cet espace/));
    assert.ok(!screen.queryByRole('button', { name: 'Chiffrer de bout en bout' }));

    await user.click(screen.getByRole('button', { name: 'Activer le chiffrement' }));
    const dialog = await screen.findByRole('dialog');
    assert.ok(dialog.textContent?.includes('pourront ouvrir les tableaux chiffrés dans cet espace'));
    assert.ok(dialog.textContent?.includes('Le reste de Mots de passe ne change pas'));
    assert.ok(dialog.textContent?.includes('plus personne ne pourra ouvrir les tableaux chiffrés'));
    assert.ok(dialog.textContent?.includes('le serveur pourra alors lire les tableaux chiffrés'));
    // Personne n'est écarté de la fonctionnalité : ce serait faux.
    assert.ok(!dialog.textContent?.includes('tenus à l’écart'));
    assert.ok(!dialog.textContent?.includes('son contenu'));
});

test('une clé qui ne protège qu’une partie : le seul détenteur et le retrait ne parlent que d’elle', async () => {
    const user = userEvent.setup();
    await mount(SEALED, PART);
    await screen.findByText(
        /Vous êtes le seul membre à détenir la clé.*plus personne ne pourra ouvrir les tableaux chiffrés/
    );
    assert.ok(
        screen.getByText(
            /Les tableaux chiffrés repassent sous la clé que le serveur garde pour l’espace : tous les membres qui y ont accès les ouvrent/
        )
    );
    // Activé, l'en-tête ne dit plus ce qui manque tant qu'il ne l'est pas.
    assert.ok(screen.getByText(/ne protège ici que les tableaux chiffrés/));
    assert.ok(!screen.queryByText(/Tant qu’il est désactivé/));
    await user.click(screen.getByRole('button', { name: 'Retirer le chiffrement' }));
    const dialog = await screen.findByRole('dialog');
    assert.ok(dialog.textContent?.includes('Les tableaux chiffrés repasseront sous la clé que le serveur garde'));
    assert.ok(dialog.textContent?.includes('le serveur pourra les lire'));
    assert.ok(!dialog.textContent?.includes('Le contenu de Mots de passe'));
});

test('une clé qui ne protège qu’une partie : le retrait en cours et la clé perdue ne parlent que d’elle', async () => {
    const user = userEvent.setup();
    let current: Status = {
        ...SEALED,
        sealed: { ...KEY, unsealing: 1_764_086_400, stale: 1 },
        members: BOTH_HOLD,
        canDisable: false
    };
    await mount(() => current, PART);
    await screen.findByText(/seuls les membres qui détiennent la clé ouvrent les tableaux chiffrés/);

    current = { ...ORPHANED, sealed: { ...KEY, stranded: [{ userId: 3, username: 'Noa' }] } };
    invalidate('memberKeys.status');
    await screen.findByText(/Rendez-lui cet accès pour rouvrir les tableaux chiffrés\./);

    current = ORPHANED;
    invalidate('memberKeys.status');
    await screen.findByText(/Les tableaux chiffrés de cet espace ne peuvent plus s’ouvrir\./);
    assert.ok(
        screen.getByText(
            /Abandonner la clé ramène Mots de passe sous la clé que le serveur garde\. Les tableaux chiffrés que cet espace contient aujourd’hui ne s’ouvriront plus\./
        )
    );
    await user.click(screen.getByRole('button', { name: 'Abandonner la clé' }));
    const dialog = await screen.findByRole('dialog');
    assert.ok(
        dialog.textContent?.includes(
            'Les tableaux chiffrés que cet espace contient aujourd’hui ne pourront plus jamais s’ouvrir.'
        )
    );
});

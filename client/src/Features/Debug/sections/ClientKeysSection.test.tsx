import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AesKey } from '@deveye/types/crypto';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import type { KeySource } from '@/keys/keyAgent';
import type { Keyring } from '@/keys/ring';
import ClientKeysSection from './ClientKeysSection';

const KEY = { provider: 'pure' } as AesKey;

const ring = (over: Partial<Keyring> = {}): Keyring => ({
    userId: 1,
    current: 2,
    keys: new Map([
        [1, KEY],
        [2, KEY]
    ]),
    held: false,
    uncovered: false,
    identity: {
        publicKey: 'A'.repeat(43),
        fingerprint: '3TJW-KUUD-UZU3-PAFD-ESGT',
        open: () => Promise.reject(new Error('la paire de papier ne s’ouvre pas'))
    },
    identityUnreadable: false,
    lost: new Set(),
    retiring: [1],
    draining: false,
    ...over
});

/** Un agent de papier : fermé, il s'ouvre sur `opened` à la première demande. */
function agent(opened: Keyring | Error, source: KeySource = 'password') {
    let held: { ring: Keyring; source: KeySource } | null = null;
    const listeners = new Set<() => void>();
    const set = (next: typeof held): void => {
        held = next;
        for (const fn of listeners) fn();
    };
    return {
        keyring: () => {
            if (opened instanceof Error) return Promise.reject(opened);
            set({ ring: opened, source });
            return Promise.resolve(opened);
        },
        held: () => held,
        forget: () => set(null),
        subscribe: (fn: () => void) => {
            listeners.add(fn);
            return () => listeners.delete(fn);
        }
    };
}

const cell = (label: string): string => screen.getByText(label).closest('tr')?.lastElementChild?.textContent ?? '';
const instanceId = (): null => null;
const settled = (): Promise<{ legacy: number; stale: number }> => Promise.resolve({ legacy: 0, stale: 0 });

test('fermé, puis ouvert : d’où viennent les clés, et ce que le serveur en sait', async () => {
    const user = userEvent.setup();
    render(
        <ClientKeysSection
            agent={agent(ring())}
            instanceId={instanceId}
            probe={() => Promise.resolve(true)}
            pending={() => Promise.resolve({ legacy: 2, stale: 1 })}
        />
    );
    assert.equal(cell('Trousseau'), 'Fermé dans cet onglet');
    assert.ok(!screen.queryByRole('button', { name: 'Oublier' }));

    await user.click(screen.getByRole('button', { name: 'Ouvrir' }));

    assert.ok(await screen.findByText('Réussi'));
    assert.equal(cell('Trousseau'), 'Ouvert par le mot de passe saisi dans cet onglet');
    assert.equal(cell('Clé courante'), 'n° 2, hors de portée du serveur');
    assert.equal(cell('Clés en retrait'), '1');
    assert.equal(cell('Copie sous le code de récupération'), 'Chaque clé a la sienne');
    assert.equal(cell('Paire de clés du compte'), '3TJW-KUUD-UZU3-PAFD-ESGT');
    assert.equal(
        cell('Cellules à passer sous la clé courante'),
        '2 restées sous un étage du serveur, 1 sous une clé en retrait'
    );
});

test('des clés gardées par le serveur le disent, sans parler de code de récupération', async () => {
    const user = userEvent.setup();
    const held = ring({ current: 1, keys: new Map([[1, KEY]]), held: true, identity: null });
    render(
        <ClientKeysSection
            agent={agent(held, 'server')}
            instanceId={instanceId}
            probe={() => Promise.resolve(true)}
            pending={settled}
        />
    );

    await user.click(screen.getByRole('button', { name: 'Ouvrir' }));

    assert.ok(await screen.findByText('Remis par le serveur, qui garde ces clés'));
    assert.equal(cell('Clé courante'), 'n° 1, gardée par le serveur');
    assert.equal(cell('Clés en retrait'), 'Aucune');
    assert.ok(!screen.queryByText('Copie sous le code de récupération'));
    assert.ok(!screen.queryByText('Paire de clés du compte'));
    assert.equal(cell('Cellules à passer sous la clé courante'), 'Rien : tout est sous la clé courante');
});

test('une clé sans copie sous le code, et une clé qui ne rouvre pas ce qu’elle scelle, se voient', async () => {
    const user = userEvent.setup();
    render(
        <ClientKeysSection
            agent={agent(ring({ uncovered: true, identity: null }), 'tab')}
            instanceId={instanceId}
            probe={() => Promise.resolve(false)}
            pending={settled}
        />
    );

    await user.click(screen.getByRole('button', { name: 'Ouvrir' }));

    assert.ok(await screen.findByText('Échoué'));
    assert.equal(cell('Trousseau'), 'Reçu d’un autre onglet de la session');
    assert.equal(cell('Copie sous le code de récupération'), 'Il en manque');
    assert.equal(cell('Paire de clés du compte'), 'Absente ou illisible');
});

test('les clés que les membres de l’espace se transmettent se lisent sans ouvrir le trousseau', async () => {
    render(
        <ClientKeysSection
            agent={agent(ring())}
            instanceId={instanceId}
            sealed={() =>
                Promise.resolve([
                    {
                        feature: 'password',
                        current: 3,
                        mine: true,
                        holders: 1,
                        stale: 2,
                        retiring: 1,
                        renewalDue: true,
                        renewing: true
                    },
                    {
                        feature: 'x-inconnue',
                        current: 5,
                        mine: false,
                        holders: 2,
                        stale: 0,
                        retiring: 0,
                        renewalDue: false,
                        renewing: false
                    }
                ])
            }
        />
    );

    assert.ok(await screen.findByText(/^Clé des membres : Mots de passe/));
    assert.equal(
        cell('Clé des membres : Mots de passe'),
        'n° 3, ce compte est seul à en avoir un exemplaire, 2 cellules à passer sous cette clé, 1 clé d’avant encore en main, à renouveler, un appareil y travaille'
    );
    assert.equal(cell('Clé des membres : x-inconnue'), 'n° 5, ce compte l’attend de 2 membres');
    assert.equal(cell('Trousseau'), 'Fermé dans cet onglet');
});

test('« Oublier » referme le trousseau de l’onglet', async () => {
    const user = userEvent.setup();
    render(<ClientKeysSection agent={agent(ring())} instanceId={instanceId} probe={() => Promise.resolve(true)} />);
    await user.click(screen.getByRole('button', { name: 'Ouvrir' }));
    await user.click(await screen.findByRole('button', { name: 'Oublier' }));

    assert.equal(cell('Trousseau'), 'Fermé dans cet onglet');
    assert.ok(!screen.queryByText('Réussi'));
});

test('une invite annulée et une panne se disent, le trousseau reste fermé', async () => {
    const user = userEvent.setup();
    const cancelled = Object.assign(new Error('cancelled'), { code: 'locked' });
    const { unmount } = render(
        <ClientKeysSection agent={agent(cancelled)} instanceId={instanceId} pending={settled} />
    );
    await user.click(screen.getByRole('button', { name: 'Ouvrir' }));
    assert.ok(await screen.findByText('Mot de passe non saisi : le trousseau reste fermé.'));
    assert.equal(cell('Trousseau'), 'Fermé dans cet onglet');
    unmount();

    render(
        <ClientKeysSection
            agent={agent(new Error('Cette instance est déconnectée.'))}
            instanceId={instanceId}
            pending={settled}
        />
    );
    await user.click(screen.getByRole('button', { name: 'Ouvrir' }));
    assert.ok(await screen.findByText('Cette instance est déconnectée.'));
});

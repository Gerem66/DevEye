import assert from 'node:assert/strict';
import { test } from 'node:test';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import type { KeySource } from '@/keys/keyAgent';
import type { Keyring } from '@/keys/ring';
import { IdentityRow } from './IdentityRow';

const FINGERPRINT = '3TJW-KUUD-UZU3-PAFD-ESGT';

const ring = (identity: Keyring['identity'], identityUnreadable = false): Keyring => ({
    userId: 1,
    current: 1,
    keys: new Map(),
    held: false,
    uncovered: false,
    identity,
    identityUnreadable,
    lost: new Set(),
    retiring: [],
    draining: false
});
const readable = ring({
    publicKey: 'A'.repeat(43),
    fingerprint: FINGERPRINT,
    open: () => Promise.reject(new Error('la paire de papier ne s’ouvre pas'))
});

interface Paper {
    /** Ce que l'onglet tient déjà. */
    held?: Keyring;
    /** Ce que le mot de passe ouvre ; une erreur pour une invite refermée ou une panne. */
    opens?: Keyring | Error;
    /** L'onglet garde ce qu'il ouvre : faux pour un compte qui redonne son mot de passe à chaque action. */
    keeps?: boolean;
    /** Ce qu'une relecture trouve. */
    refreshed?: Keyring;
    /** Le trousseau une fois la paire remplacée ; une erreur pour un refus. */
    replaced?: Keyring | Error;
}

/** Un agent de papier, qui compte ce qu'on lui demande. */
function agent({ held: start, opens, keeps = true, refreshed, replaced }: Paper) {
    let held: { ring: Keyring; source: KeySource } | null = start ? { ring: start, source: 'password' } : null;
    const listeners = new Set<() => void>();
    const set = (next: Keyring): void => {
        held = { ring: next, source: 'password' };
        for (const fn of listeners) fn();
    };
    const calls = { keyring: 0, refresh: 0, replace: 0 };
    return {
        calls,
        keyring: () => {
            calls.keyring += 1;
            if (!opens || opens instanceof Error) return Promise.reject(opens ?? new Error('rien à ouvrir'));
            if (keeps) set(opens);
            return Promise.resolve(opens);
        },
        refresh: () => {
            calls.refresh += 1;
            if (refreshed) set(refreshed);
            return Promise.resolve();
        },
        replaceIdentity: () => {
            calls.replace += 1;
            if (!replaced || replaced instanceof Error)
                return Promise.reject(replaced ?? new Error('rien à remplacer'));
            if (keeps) set(replaced);
            return Promise.resolve(replaced);
        },
        held: () => held,
        subscribe: (fn: () => void) => {
            listeners.add(fn);
            return () => listeners.delete(fn);
        }
    };
}

const instanceId = (): null => null;

test('l’empreinte que l’onglet tient s’affiche, et se copie', () => {
    render(<IdentityRow agent={agent({ held: readable })} instanceId={instanceId} />);
    assert.ok(screen.getByText(FINGERPRINT));
    assert.ok(screen.getByRole('button', { name: 'Copier l’empreinte' }));
    assert.ok(!screen.queryByRole('button', { name: 'Afficher' }));
});

test('un onglet sans les clés la montre une fois le mot de passe saisi', async () => {
    const user = userEvent.setup();
    const paper = agent({ opens: readable });
    render(<IdentityRow agent={paper} instanceId={instanceId} />);
    assert.ok(!screen.queryByText(FINGERPRINT));
    assert.ok(screen.getByText(/s’affiche une fois votre mot de passe saisi/));

    await user.click(screen.getByRole('button', { name: 'Afficher' }));
    assert.ok(await screen.findByText(FINGERPRINT));
    assert.equal(paper.calls.keyring, 1);
});

test('elle reste affichée pour un compte dont l’onglet ne garde rien', async () => {
    const user = userEvent.setup();
    const paper = agent({ opens: readable, keeps: false });
    render(<IdentityRow agent={paper} instanceId={instanceId} />);
    await user.click(screen.getByRole('button', { name: 'Afficher' }));
    assert.ok(await screen.findByText(FINGERPRINT));
    assert.equal(paper.held(), null);
});

test('l’invite refermée ne dit rien, une panne se dit', async () => {
    const user = userEvent.setup();
    const cancelled = Object.assign(new Error('cancelled'), { code: 'locked' });
    const { unmount } = render(<IdentityRow agent={agent({ opens: cancelled })} instanceId={instanceId} />);
    await user.click(screen.getByRole('button', { name: 'Afficher' }));
    assert.ok(await screen.findByRole('button', { name: 'Afficher' }));
    assert.ok(!screen.queryByRole('alert'));
    unmount();

    render(
        <IdentityRow agent={agent({ opens: new Error('Cette instance est déconnectée.') })} instanceId={instanceId} />
    );
    await user.click(screen.getByRole('button', { name: 'Afficher' }));
    assert.ok(await screen.findByText(/n’a pas pu être lue|déconnectée/));
});

test('une clé que l’onglet n’a pas su lire se relit sans redemander le mot de passe', async () => {
    const user = userEvent.setup();
    const paper = agent({ held: ring(null), refreshed: readable });
    render(<IdentityRow agent={paper} instanceId={instanceId} />);
    assert.ok(screen.getByText(/n’a pas pu lire/));

    await user.click(screen.getByRole('button', { name: 'Réessayer' }));
    assert.ok(await screen.findByText(FINGERPRINT));
    assert.deepEqual(paper.calls, { keyring: 0, refresh: 1, replace: 0 });
    assert.ok(!screen.queryByRole('button', { name: 'Remplacer la clé' }));
});

test('une clé que le mot de passe n’ouvre plus se remplace, après avoir dit ce que cela engage', async () => {
    const user = userEvent.setup();
    const paper = agent({ held: ring(null, true), replaced: readable });
    render(<IdentityRow agent={paper} instanceId={instanceId} />);
    assert.ok(screen.getByText(/Votre mot de passe n’ouvre plus votre/));
    assert.ok(!screen.queryByRole('button', { name: 'Réessayer' }));

    await user.click(screen.getByRole('button', { name: 'Remplacer la clé' }));
    const dialog = await screen.findByRole('dialog');
    assert.ok(dialog.textContent?.includes('ne s’ouvrira pas avec la nouvelle'));
    assert.ok(dialog.textContent?.includes('ce contenu est perdu'));
    assert.equal(paper.calls.replace, 0);

    await user.click(screen.getAllByRole('button', { name: 'Remplacer la clé' }).at(-1) as HTMLElement);
    assert.ok(await screen.findByText(FINGERPRINT));
    assert.equal(paper.calls.replace, 1);
});

test('un remplacement refusé se dit, et laisse le geste en place', async () => {
    const user = userEvent.setup();
    const paper = agent({ held: ring(null, true), replaced: new Error('Cette instance est déconnectée.') });
    render(<IdentityRow agent={paper} instanceId={instanceId} />);
    await user.click(screen.getByRole('button', { name: 'Remplacer la clé' }));
    await user.click(screen.getAllByRole('button', { name: 'Remplacer la clé' }).at(-1) as HTMLElement);
    assert.ok(await screen.findByText(/n’a pas pu être remplacée|déconnectée/));
    assert.ok(screen.getByRole('button', { name: 'Remplacer la clé' }));
});

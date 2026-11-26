import assert from 'node:assert/strict';
import { test } from 'node:test';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import type { SavedSignature } from '../contracts/signatures';
import { SignatureLibrary, type LibraryProps } from './SignatureLibrary';

/**
 * La bibliothèque ne demande rien d'elle-même : tant que l'onglet n'a pas la
 * clé des signatures gardées, elle le dit et offre de la donner.
 */

const SIGNED: SavedSignature = { id: 4, role: 'signature', data: { kind: 'text', text: 'Camille' }, createdAt: 1 };

function mount(over: Partial<LibraryProps>) {
    const calls: string[] = [];
    const props: LibraryProps = {
        saved: [SIGNED],
        locked: false,
        onUnlock: () => calls.push('unlock'),
        current: { signature: null, initials: null },
        onPick: (role, saved) => calls.push(`pick:${role}:${saved.id}`),
        onRemove: (id) => calls.push(`remove:${id}`),
        onNew: (role) => calls.push(`new:${role}`),
        ...over
    };
    render(<SignatureLibrary role='signature' {...props} />);
    return calls;
}

test('verrouillée, elle dit pourquoi et offre de déverrouiller, sans rien montrer', async () => {
    const calls = mount({ saved: null, locked: true });
    assert.ok(screen.getByText(/chiffrées dans votre navigateur/));
    assert.ok(!screen.queryByRole('list'));
    assert.ok(!screen.queryByText('Aucune signature gardée sur votre compte.'));
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Déverrouiller' }));
    // Une signature neuve se fait sans les anciennes.
    await user.click(screen.getByRole('button', { name: 'Nouvelle signature' }));
    assert.deepEqual(calls, ['unlock', 'new:signature']);
});

test('ouverte, elle montre celles du rôle et laisse en prendre ou en retirer une', async () => {
    const calls = mount({});
    assert.ok(screen.getByText('Camille'));
    assert.ok(!screen.queryByRole('button', { name: 'Déverrouiller' }));
    const user = userEvent.setup();
    await user.click(screen.getByTitle('Utiliser cette signature'));
    await user.click(screen.getByRole('button', { name: 'Retirer du compte' }));
    assert.deepEqual(calls, ['pick:signature:4', 'remove:4']);
});

test('sans signature gardée pour ce rôle, elle le dit', () => {
    mount({ saved: [{ ...SIGNED, role: 'initials' }] });
    assert.ok(screen.getByText('Aucune signature gardée sur votre compte.'));
});

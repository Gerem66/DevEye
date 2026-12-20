import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SecrecyStatus } from '@deveye/types';
import { render, screen, waitFor } from '@testing-library/react';

import { getSecrecy } from '@/stores/secrecy';
import { fakeServer } from '@/test/fakeServer';
import ClientProtectionNote from './index';

const server = fakeServer();

const ENCRYPTED: SecrecyStatus = {
    enabled: true,
    unlocked: true,
    recoveryEnabled: false,
    kdf: { scheme: 'legacy' },
    recovery: null,
    reAuthInterval: null,
    unlockedUntil: Date.now() + 60_000
};

async function mount(kind: 'personal' | 'shared', scope?: 'workspace' | 'account') {
    server.workspace(kind);
    await server.connect();
    return render(
        <ClientProtectionNote manifest={{ id: 'password' }} what='ce coffre' scope={scope} className='note' />
    );
}

test('dans un espace partagé, dit que le serveur garde de quoi lire', async () => {
    await mount('shared');
    const note = await screen.findByText(/Les membres de cet espace partagé accèdent au contenu de ce coffre/);
    assert.ok(note.textContent?.includes('le serveur garde de quoi le lire'));
    assert.equal(note.className, 'note');
});

test('chiffré de bout en bout, dit que seuls les membres qui détiennent la clé lisent', async () => {
    server.ciphers.protection = 'endToEnd';
    await mount('shared');
    await screen.findByRole('button', { name: 'Chiffré de bout en bout' });
    assert.ok(screen.getByText(/seuls les membres qui détiennent la clé de ce coffre/));
    assert.ok(screen.getByText(/pas le serveur/));
});

test('dans un espace personnel sans chiffrement par mot de passe, renvoie à Sécurité', async () => {
    await mount('personal');
    await screen.findByText(/Le chiffrement par mot de passe n’est pas activé \(Sécurité\)/);
});

test('dit que le serveur ne peut pas lire, là où le chiffre le dit', async () => {
    server.on('secrecy.status', () => ({ status: ENCRYPTED }));
    server.ciphers.protection = 'zeroKnowledge';
    await mount('personal');
    await screen.findByRole('button', { name: 'Chiffré dans votre navigateur' });
    assert.ok(screen.getByText(/le serveur ne peut pas lire le\s+contenu de ce coffre/));
});

test('dit la conversion en cours tant que le serveur garde encore une clé', async () => {
    server.on('secrecy.status', () => ({ status: ENCRYPTED }));
    await mount('personal');
    await waitFor(() => assert.equal(getSecrecy().enabled, true));
    await screen.findByText(/finit de passer sous la clé de ce navigateur/);
});

test('pour ce qui est au compte, ne parle pas de l’espace partagé où l’on est assis', async () => {
    await mount('shared', 'account');
    await screen.findByText(/Le chiffrement par mot de passe n’est pas activé/);
    assert.ok(!screen.queryByText(/espace partagé/));
});

test('ne dit rien tant que l’onglet n’a pas la clé', async () => {
    server.ciphers.held = false;
    const { container } = await mount('personal');
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(container.textContent, '');
});

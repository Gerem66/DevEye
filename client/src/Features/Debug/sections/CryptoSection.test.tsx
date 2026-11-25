import assert from 'node:assert/strict';
import { test } from 'node:test';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import CryptoSection from './CryptoSection';
import type { CryptoBenchReport } from './cryptoBench';

const REPORT: CryptoBenchReport = {
    provider: 'webcrypto',
    checks: [
        { name: 'SHA-256', ok: true },
        { name: 'Sealed cell', ok: true }
    ],
    argon2: [
        { id: 'standard', ms: 412, matches: true },
        { id: 'light', ms: 96.4, matches: true }
    ],
    timings: [
        { id: 'seal', ms: 3.2 },
        { id: 'open', ms: 2.9 },
        { id: 'hkdf', ms: 0.1 },
        { id: 'x25519', ms: 0.4 }
    ],
    tabs: 'usable'
};

const cell = (label: string): string =>
    screen.getByText(label, { exact: false }).closest('tr')?.lastElementChild?.textContent ?? '';

test('mesure avec les fonctions du navigateur, et dit ce que chaque opération coûte', async () => {
    const user = userEvent.setup();
    const asked: string[] = [];
    render(
        <CryptoSection
            native
            measure={(kind) => {
                asked.push(kind);
                return Promise.resolve(REPORT);
            }}
        />
    );

    await user.click(screen.getByRole('button', { name: 'Mesurer' }));

    assert.ok(await screen.findByText('Avec les fonctions du navigateur'));
    assert.deepEqual(asked, ['webcrypto']);
    assert.equal(cell('Réponses connues'), '2 sur 2');
    assert.equal(cell('64 Mio et 3 passes'), '412 ms');
    assert.equal(screen.getAllByText('La même que le serveur tirerait').length, 2);
    assert.equal(cell('Sceller 1 Mio'), '3,2 ms');
    assert.equal(cell('Dériver une clé d’une autre'), '0,1 ms');
    assert.equal(cell('Une clé confiée à un autre onglet'), 'Elle y arrive, et ouvre ce qu’elle a scellé');
});

test('le repli se mesure à la demande, et nomme ce qui ne répond pas comme attendu', async () => {
    const user = userEvent.setup();
    const asked: string[] = [];
    render(
        <CryptoSection
            native
            measure={(kind) => {
                asked.push(kind);
                return Promise.resolve({
                    ...REPORT,
                    provider: 'pure',
                    checks: [
                        { name: 'SHA-256', ok: true },
                        { name: 'Sealed cell', ok: false, detail: 'round trip' }
                    ],
                    argon2: [
                        { id: 'standard', ms: 900, matches: false },
                        { id: 'light', ms: null, matches: false, error: 'mémoire refusée' }
                    ],
                    timings: [{ id: 'hkdf', ms: 0 }],
                    tabs: 'refused'
                });
            }}
        />
    );

    await user.click(screen.getByRole('button', { name: 'Repli' }));
    await user.click(screen.getByRole('button', { name: 'Mesurer' }));

    assert.ok(await screen.findByText('Avec le repli'));
    assert.deepEqual(asked, ['pure']);
    assert.equal(cell('Réponses connues'), '1 sur 2');
    assert.ok(screen.getByText('Cellule scellée : round trip'));
    assert.ok(screen.getByText('Différente de celle que le serveur tirerait'));
    assert.ok(screen.getByText('Le calcul a échoué : mémoire refusée'));
    assert.equal(cell('Dériver une clé d’une autre'), 'moins de 0,1 ms');
    assert.equal(cell('Une clé confiée à un autre onglet'), 'Le navigateur refuse de l’envoyer');
});

test('sur une page en http, seul le repli existe, et la page dit ce que cela change', async () => {
    const user = userEvent.setup();
    const asked: string[] = [];
    render(
        <CryptoSection
            native={false}
            measure={(kind) => {
                asked.push(kind);
                return Promise.reject(new Error('Le calcul de la clé n’a pas pu démarrer.'));
            }}
        />
    );

    assert.ok(screen.getByText(/Cette page est servie en http/));
    assert.ok(!screen.queryByRole('group', { name: 'Fonctions de chiffrement à mesurer' }));

    await user.click(screen.getByRole('button', { name: 'Mesurer' }));
    assert.ok(await screen.findByText('Le calcul de la clé n’a pas pu démarrer.'));
    assert.deepEqual(asked, ['pure']);
});

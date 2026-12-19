import assert from 'node:assert/strict';
import { test } from 'node:test';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { SearchToolbar } from './SearchToolbar';

/**
 * La barre ne tient aucun état : elle lit le texte du champ et rend celui qui
 * le remplace. Ces tests regardent donc ce qu'elle écrit, et ce qu'elle dit
 * être posé.
 */

const TODAY = new Date(2026, 11, 19, 15, 30);

function mount(value: string, caret = value.length) {
    const writes: { value: string; caret?: number }[] = [];
    render(
        <SearchToolbar
            value={value}
            caretAt={() => caret}
            today={TODAY}
            onChange={(next, at) => writes.push(at === undefined ? { value: next } : { value: next, caret: at })}
        />
    );
    return writes;
}

test('une puce de champ écrit son mot-clé au curseur et dit où reprendre la frappe', async () => {
    const writes = mount('facture devis', 7);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'De' }));
    await user.click(screen.getByRole('button', { name: 'Contenu' }));
    await user.click(screen.getByRole('button', { name: 'Sans' }));
    assert.deepEqual(writes, [
        { value: 'facture de: devis', caret: 11 },
        { value: 'facture contenu: devis', caret: 16 },
        { value: 'facture - devis', caret: 9 }
    ]);
});

test('une puce d’état dit si elle est posée, et bascule', async () => {
    const writes = mount('facture is:unread');
    const user = userEvent.setup();
    const pressed = (name: string): boolean =>
        screen.getByRole('button', { name }).getAttribute('aria-pressed') === 'true';
    assert.ok(pressed('Non lu'));
    assert.ok(!pressed('Pièce jointe'));
    assert.ok(!pressed('Marqué'));

    await user.click(screen.getByRole('button', { name: 'Non lu' }));
    await user.click(screen.getByRole('button', { name: 'Pièce jointe' }));
    assert.deepEqual(writes, [{ value: 'facture' }, { value: 'facture is:unread avec:pj' }]);
});

test('le menu Date pose une période comptée depuis aujourd’hui, et l’efface', async () => {
    const writes = mount('facture avant:hier');
    const user = userEvent.setup();
    const open = () => user.click(screen.getByRole('button', { name: 'Filtrer par date' }));

    await open();
    // Rien de lisible n'est posé : il n'y a pas de période à retirer.
    assert.ok(screen.getByRole<HTMLButtonElement>('menuitem', { name: 'Toutes les dates' }).disabled);
    await user.click(screen.getByRole('menuitem', { name: '7 derniers jours' }));
    await open();
    await user.click(screen.getByRole('menuitem', { name: '30 derniers jours' }));
    await open();
    await user.click(screen.getByRole('menuitem', { name: 'Cette année' }));
    assert.deepEqual(writes, [
        { value: 'facture après:2026-12-12' },
        { value: 'facture après:2026-11-19' },
        { value: 'facture après:2026-01-01' }
    ]);
});

test('une période posée se retire par le menu', async () => {
    const writes = mount('depuis:2026-01-01 facture');
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Filtrer par date' }));
    await user.click(screen.getByRole('menuitem', { name: 'Toutes les dates' }));
    assert.deepEqual(writes, [{ value: 'facture' }]);
});

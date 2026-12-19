import assert from 'node:assert/strict';
import { test } from 'node:test';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import type { MailFolder, MailRule } from '../contracts/domain';
import { RulesPopup } from './RulesPopup';

function folder(id: number, name: string, parentId: number | null = null): MailFolder {
    return {
        id,
        accountId: 1,
        parentId,
        name,
        specialUse: id === 1 ? 'inbox' : 'other',
        sortOrder: id,
        unreadCount: 0,
        totalCount: 0
    };
}

function rule(id: number, folderId: number | null, query: string, over: Partial<MailRule> = {}): MailRule {
    return { id, accountId: 1, folderId, query, markRead: false, enabled: true, created: id, ...over };
}

const FOLDERS = [folder(1, 'Réception'), folder(2, 'Clients'), folder(3, 'Dupont', 2), folder(4, 'Lettres')];

const RULES = [
    rule(1, 4, 'de:lettre', { markRead: true }),
    rule(2, 3, 'de:dupont'),
    rule(3, null, 'objet:devis'),
    rule(4, 4, 'objet:promo', { enabled: false })
];

function mount(over: { rules?: MailRule[]; folderId?: number | null; guarded?: boolean } = {}) {
    const calls: string[] = [];
    render(
        <RulesPopup
            open
            onClose={() => calls.push('close')}
            rules={over.rules ?? RULES}
            folders={FOLDERS}
            folderId={over.folderId ?? null}
            guarded={over.guarded ?? false}
            onAdd={() => calls.push('add')}
            onEdit={(r) => calls.push(`edit:${r.id}`)}
        />
    );
    return calls;
}

const groupLabels = (): (string | null)[] =>
    screen.getAllByRole('region').map((group) => group.getAttribute('aria-label'));

const rowsOf = (name: string): string[] =>
    within(screen.getByRole('region', { name }))
        .getAllByRole('button')
        .map((row) => row.textContent ?? '');

test('range les règles par dossier, dit leur état, et met à part celles qui ont perdu le leur', async () => {
    const calls = mount();
    const user = userEvent.setup();
    assert.ok(await screen.findByText('Règles de tri'));
    assert.deepEqual(groupLabels(), ['Clients / Dupont', 'Lettres', 'Dossier introuvable']);
    assert.deepEqual(rowsOf('Lettres'), ['de:lettremarque lu', 'objet:promoen pause']);
    assert.deepEqual(rowsOf('Dossier introuvable'), ['objet:devis']);
    assert.ok(screen.getByText(/Leur dossier a quitté la boîte/));
    // Une boîte ouverte est relevée en fond : rien à dire de plus.
    assert.ok(!screen.queryByText(/Cette boîte est protégée/));

    await user.click(screen.getByRole('button', { name: /^de:dupont/ }));
    await user.click(screen.getByRole('button', { name: 'Ajouter une règle' }));
    assert.deepEqual(calls, ['edit:2', 'add']);
});

test('ouverte depuis un dossier, ne montre que ce qui range chez lui', async () => {
    mount({ folderId: 4 });
    assert.ok(await screen.findByText('Règles de « Lettres »'));
    assert.deepEqual(groupLabels(), ['Lettres']);
    assert.ok(!screen.queryByRole('button', { name: /^de:dupont/ }));
});

test('dit quoi faire quand il n’y a pas encore de règle', async () => {
    mount({ rules: [] });
    assert.ok(await screen.findByText(/Aucune règle pour l’instant/));
});

test('un dossier sans règle le dit, sans renvoyer à la recherche', async () => {
    mount({ folderId: 2 });
    assert.ok(await screen.findByText('Aucune règle ne range dans ce dossier.'));
});

test('une boîte protégée dit quand ses règles s’appliquent', async () => {
    mount({ guarded: true });
    assert.ok(
        await screen.findByText(
            'Cette boîte est protégée : ses règles s’appliquent à l’ouverture de sa boîte de réception.'
        )
    );
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import type { MailFolder } from '../contracts/domain';
import { FolderSelect, isFolderChoiceReady, type FolderChoice } from './FolderSelect';

function folder(id: number, name: string, parentId: number | null): MailFolder {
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

const FOLDERS = [folder(1, 'Réception', null), folder(2, 'Clients', null), folder(3, 'Dupont', 2)];

/** Le composant est contrôlé : l'hôte de test tient le choix, et le note. */
function mount(): FolderChoice[] {
    const choices: FolderChoice[] = [];
    function Host() {
        const [choice, setChoice] = useState<FolderChoice>(null);
        return (
            <FolderSelect
                folders={FOLDERS}
                excludeIds={[1]}
                value={choice}
                onChange={(next) => {
                    choices.push(next);
                    setChoice(next);
                }}
            />
        );
    }
    render(<Host />);
    return choices;
}

test('propose les dossiers par leur chemin, sans celui d’où l’on range', async () => {
    const choices = mount();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /^Dossier/ }));
    const labels = screen.getAllByRole('option').map((option) => option.textContent ?? '');
    assert.deepEqual(labels, ['Clients', 'Clients / Dupont', 'Nouveau dossier…']);
    await user.click(screen.getByRole('option', { name: 'Clients / Dupont' }));
    assert.deepEqual(choices, [{ kind: 'folder', folderId: 3 }]);
    assert.ok(!screen.queryByRole('textbox', { name: 'Nom du nouveau dossier' }));
});

test('un nouveau dossier se nomme sur place', async () => {
    const choices = mount();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /^Dossier/ }));
    await user.click(screen.getByRole('option', { name: 'Nouveau dossier…' }));
    await user.type(screen.getByRole('textbox', { name: 'Nom du nouveau dossier' }), 'Devis');
    assert.deepEqual(choices.at(0), { kind: 'new', name: '' });
    assert.deepEqual(choices.at(-1), { kind: 'new', name: 'Devis' });
});

test('un choix est prêt quand il désigne de quoi ranger', () => {
    assert.ok(!isFolderChoiceReady(null));
    assert.ok(isFolderChoiceReady({ kind: 'folder', folderId: 3 }));
    assert.ok(!isFolderChoiceReady({ kind: 'new', name: '   ' }));
    assert.ok(isFolderChoiceReady({ kind: 'new', name: ' Devis ' }));
});

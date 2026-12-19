import assert from 'node:assert/strict';
import { test } from 'node:test';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { OpenPopup } from 'deveye-sdk-client';

import type { MailFolder } from '../contracts/domain';
import {
    MOVE_TO_FOLDER_POPUP,
    MoveToFolderPopup,
    type MoveToFolderInput,
    type MoveToFolderResult
} from './MoveToFolderPopup';

function folder(id: number, name: string): MailFolder {
    return {
        id,
        accountId: 1,
        parentId: null,
        name,
        specialUse: id === 1 ? 'inbox' : 'other',
        sortOrder: id,
        unreadCount: 0,
        totalCount: 0
    };
}

const INPUT: MoveToFolderInput = {
    title: 'Déplacer 2 messages',
    confirmLabel: 'Déplacer',
    folders: [folder(1, 'Réception'), folder(2, 'Clients')],
    excludeIds: [1]
};

function open(input: MoveToFolderInput = INPUT): Promise<MoveToFolderResult> {
    render(<MoveToFolderPopup />);
    return OpenPopup<MoveToFolderResult>(MOVE_TO_FOLDER_POPUP, input);
}

test('ne laisse déplacer qu’une fois un dossier choisi, et rend ce choix', async () => {
    const result = open();
    const user = userEvent.setup();
    assert.ok(await screen.findByText('Déplacer 2 messages'));
    const confirm = screen.getByRole<HTMLButtonElement>('button', { name: 'Déplacer' });
    assert.ok(confirm.disabled);

    await user.click(screen.getByRole('button', { name: /^Dossier/ }));
    // Un dossier écarté n'est pas une destination.
    assert.ok(!screen.queryByRole('option', { name: 'Réception' }));
    await user.click(screen.getByRole('option', { name: 'Clients' }));
    assert.ok(!confirm.disabled);
    await user.click(confirm);
    assert.deepEqual(await result, { kind: 'folder', folderId: 2 });
});

test('un nouveau dossier attend son nom', async () => {
    const result = open();
    const user = userEvent.setup();
    assert.ok(await screen.findByText('Déplacer 2 messages'));
    await user.click(screen.getByRole('button', { name: /^Dossier/ }));
    await user.click(screen.getByRole('option', { name: 'Nouveau dossier…' }));
    const confirm = screen.getByRole<HTMLButtonElement>('button', { name: 'Déplacer' });
    assert.ok(confirm.disabled);
    await user.type(screen.getByRole('textbox', { name: 'Nom du nouveau dossier' }), 'Devis');
    await user.click(confirm);
    assert.deepEqual(await result, { kind: 'new', name: 'Devis' });
});

test('annuler ne rend rien', async () => {
    const result = open();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Annuler' }));
    assert.equal(await result, null);
});

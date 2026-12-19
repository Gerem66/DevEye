import assert from 'node:assert/strict';
import { test } from 'node:test';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import type { MailFolder } from '../contracts/domain';
import { FolderTree } from './FolderTree';

/**
 * L'arbre sans le geste de glisser, que jsdom ne sait pas situer : ce qu'il
 * montre et replie, et ce que le menu d'un dossier offre selon sa place et son
 * rôle. Le geste lui-même se décide dans `folderTree.ts`, testé à part.
 */

function folder(id: number, name: string, parentId: number | null, over: Partial<MailFolder> = {}): MailFolder {
    return {
        id,
        accountId: 1,
        parentId,
        name,
        specialUse: 'other',
        sortOrder: id,
        unreadCount: 0,
        totalCount: 0,
        ...over
    };
}

const FOLDERS: MailFolder[] = [
    folder(1, 'Réception', null, { specialUse: 'inbox', unreadCount: 3 }),
    folder(2, 'Clients', null),
    folder(3, 'Dupont', 2)
];

function mount(ruleCounts: ReadonlyMap<number, number> = new Map()) {
    const calls: string[] = [];
    render(
        <FolderTree
            folders={FOLDERS}
            selectedId={1}
            ruleCounts={ruleCounts}
            onSelect={(f) => calls.push(`select:${f.id}`)}
            onAction={(f, action) => calls.push(`${action}:${f.id}`)}
            onReorder={(ids) => calls.push(`reorder:${ids.join(',')}`)}
            onNest={(f, parent) => calls.push(`nest:${f.id}:${parent?.id ?? 'racine'}`)}
            onDragStateChange={() => {}}
        />
    );
    return calls;
}

async function menuOf(user: ReturnType<typeof userEvent.setup>, name: string): Promise<string[]> {
    await user.click(screen.getByRole('button', { name: `Actions sur « ${name} »` }));
    const labels = screen.getAllByRole('menuitem').map((item) => item.textContent ?? '');
    await user.keyboard('{Escape}');
    return labels;
}

test('un sous-dossier se replie et se déplie sous le sien', async () => {
    const calls = mount();
    const user = userEvent.setup();
    assert.ok(screen.getByRole('button', { name: 'Dupont' }));
    assert.ok(screen.getByLabelText('3 non lus'));
    // Seul un dossier qui en porte d'autres a de quoi se replier.
    assert.ok(!screen.queryByRole('button', { name: 'Replier « Réception »' }));

    await user.click(screen.getByRole('button', { name: 'Replier « Clients »' }));
    assert.ok(!screen.queryByRole('button', { name: 'Dupont' }));
    await user.click(screen.getByRole('button', { name: 'Déplier « Clients »' }));

    await user.click(screen.getByRole('button', { name: 'Dupont' }));
    assert.deepEqual(calls, ['select:3']);
});

test('le menu n’offre que ce que le serveur de mail accepterait', async () => {
    mount();
    const user = userEvent.setup();
    assert.deepEqual(await menuOf(user, 'Réception'), [
        'Tout marquer comme lu',
        'Nouveau sous-dossier',
        'Règles de tri'
    ]);
    assert.deepEqual(await menuOf(user, 'Clients'), [
        'Tout marquer comme lu',
        'Nouveau sous-dossier',
        'Règles',
        'Renommer',
        'Supprimer'
    ]);
    assert.deepEqual(await menuOf(user, 'Dupont'), [
        'Tout marquer comme lu',
        'Nouveau sous-dossier',
        'Règles',
        'Mettre à la racine',
        'Renommer',
        'Supprimer'
    ]);
});

test('« Mettre à la racine » sort le sous-dossier, sans glisser', async () => {
    const calls = mount();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Actions sur « Dupont »' }));
    await user.click(screen.getByRole('menuitem', { name: 'Mettre à la racine' }));
    assert.deepEqual(calls, ['nest:3:racine']);
});

test('un dossier où des règles rangent le montre, et son menu les compte', async () => {
    const calls = mount(new Map([[2, 2]]));
    const user = userEvent.setup();
    assert.ok(screen.getByRole('img', { name: '2 règles rangent ici' }));
    assert.ok((await menuOf(user, 'Clients')).includes('Règles (2)'));
    assert.ok((await menuOf(user, 'Dupont')).includes('Règles'));
    // Les règles trient la boîte de réception : son menu ouvre la liste entière.
    await user.click(screen.getByRole('button', { name: 'Actions sur « Réception »' }));
    await user.click(screen.getByRole('menuitem', { name: 'Règles de tri' }));
    assert.deepEqual(calls, ['rules:1']);
});

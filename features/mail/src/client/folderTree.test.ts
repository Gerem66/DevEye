import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { MailFolder } from '../contracts/domain';
import { buildFolderTree, canNest, depthFirstIds, folderPathLabel, type FolderNode } from './folderTree';

function folder(id: number, parentId: number | null, over: Partial<MailFolder> = {}): MailFolder {
    return {
        id,
        accountId: 1,
        parentId,
        name: `D${id}`,
        specialUse: 'other',
        sortOrder: id,
        unreadCount: 0,
        totalCount: 0,
        ...over
    };
}

/**
 * 1 Réception · 2 Clients (3 Dupont (5 Devis), 4 Martin) · 6 Perso
 * La liste arrive dans l'ordre du serveur, un enfant pouvant précéder son parent.
 */
const names = (nodes: FolderNode[]): string[] => nodes.map((node) => node.folder.name);
const FOLDERS: MailFolder[] = [
    folder(1, null, { specialUse: 'inbox' }),
    folder(3, 2),
    folder(2, null),
    folder(5, 3),
    folder(4, 2),
    folder(6, null)
];

describe('buildFolderTree', () => {
    it('range chaque dossier sous son parent', () => {
        assert.deepEqual(depthFirstIds(buildFolderTree(FOLDERS)), [1, 2, 3, 5, 4, 6]);
    });

    it('lit les frères dans un ordre fixe : les rôles d’abord, puis les noms', () => {
        const tree = buildFolderTree([
            folder(1, null, { name: 'Zoo' }),
            folder(2, null, { name: 'Corbeille', specialUse: 'trash' }),
            folder(3, null, { name: 'écoles' }),
            folder(4, null, { name: 'Dossier 10' }),
            folder(5, null, { name: 'Réception', specialUse: 'inbox' }),
            folder(6, null, { name: 'Dossier 2' }),
            folder(7, null, { name: 'Brouillons', specialUse: 'drafts' }),
            folder(8, null, { name: 'banque' }),
            folder(9, 1, { name: 'Tigres' }),
            folder(10, 1, { name: 'Envoyés', specialUse: 'sent' }),
            folder(11, 1, { name: 'girafes' })
        ]);
        assert.deepEqual(names(tree), [
            'Réception',
            'Brouillons',
            'Corbeille',
            'banque',
            'Dossier 2',
            'Dossier 10',
            'écoles',
            'Zoo'
        ]);
        assert.deepEqual(names(tree.at(-1)?.children ?? []), ['Envoyés', 'girafes', 'Tigres']);
    });

    it('met à la racine un dossier dont le parent n’est pas listé', () => {
        assert.deepEqual(depthFirstIds(buildFolderTree([folder(7, 99), folder(8, 7)])), [7, 8]);
    });

    it('ne perd aucun dossier quand les parents bouclent', () => {
        const ids = depthFirstIds(buildFolderTree([folder(1, 2), folder(2, 1), folder(3, 1)]));
        assert.deepEqual([...ids].sort(), [1, 2, 3]);
    });
});

describe('canNest', () => {
    it('accepte un autre dossier, ou la racine pour un sous-dossier', () => {
        assert.equal(canNest(FOLDERS, 6, 2), true);
        assert.equal(canNest(FOLDERS, 6, 1), true);
        assert.equal(canNest(FOLDERS, 3, null), true);
    });

    it('refuse lui-même, l’un des siens, son parent actuel et la racine quand il y est', () => {
        assert.equal(canNest(FOLDERS, 2, 2), false);
        assert.equal(canNest(FOLDERS, 2, 5), false);
        assert.equal(canNest(FOLDERS, 3, 2), false);
        assert.equal(canNest(FOLDERS, 6, null), false);
    });

    it('ne range jamais un dossier à rôle', () => {
        assert.equal(canNest(FOLDERS, 1, 6), false);
    });
});

describe('folderPathLabel', () => {
    it('lit le chemin depuis la racine', () => {
        assert.equal(folderPathLabel(FOLDERS, 5), 'D2 / D3 / D5');
        assert.equal(folderPathLabel(FOLDERS, 6), 'D6');
    });
});

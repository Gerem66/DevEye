import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { MailFolder } from '../contracts/domain';
import { buildFolderTree, canNest, depthFirstIds, folderPathLabel, reorderSiblings, siblingIds } from './folderTree';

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
const FOLDERS: MailFolder[] = [
    folder(1, null, { specialUse: 'inbox' }),
    folder(3, 2),
    folder(2, null),
    folder(5, 3),
    folder(4, 2),
    folder(6, null)
];

describe('buildFolderTree', () => {
    it('range chaque dossier sous son parent, dans l’ordre de la liste', () => {
        assert.deepEqual(depthFirstIds(buildFolderTree(FOLDERS)), [1, 2, 3, 5, 4, 6]);
    });

    it('met à la racine un dossier dont le parent n’est pas listé', () => {
        assert.deepEqual(depthFirstIds(buildFolderTree([folder(7, 99), folder(8, 7)])), [7, 8]);
    });

    it('ne perd aucun dossier quand les parents bouclent', () => {
        const ids = depthFirstIds(buildFolderTree([folder(1, 2), folder(2, 1), folder(3, 1)]));
        assert.deepEqual([...ids].sort(), [1, 2, 3]);
    });
});

describe('siblingIds / reorderSiblings', () => {
    it('donne les frères d’un dossier, lui compris', () => {
        assert.deepEqual(siblingIds(FOLDERS, 4), [3, 4]);
        assert.deepEqual(siblingIds(FOLDERS, 6), [1, 2, 6]);
        assert.deepEqual(siblingIds(FOLDERS, 99), []);
    });

    it('réordonne un groupe sans toucher aux autres, chaque dossier gardant les siens', () => {
        assert.deepEqual(reorderSiblings(FOLDERS, [4, 3]), [1, 2, 4, 3, 5, 6]);
        assert.deepEqual(reorderSiblings(FOLDERS, [6, 1, 2]), [6, 1, 2, 3, 5, 4]);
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

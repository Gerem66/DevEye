import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { MailFolder, MailRule } from '../contracts/domain';
import { groupRules, isRuleQueryReady, ORPHAN_RULES_LABEL, ruleCounts, ruleEffect, ruleQueryIssue } from './rules';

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

function rule(id: number, folderId: number | null, query = 'de:dupont'): MailRule {
    return { id, accountId: 1, folderId, query, markRead: false, enabled: true, created: id };
}

const FOLDERS = [folder(1, 'Réception'), folder(2, 'Clients'), folder(3, 'Dupont', 2), folder(4, 'Lettres')];

describe('la recherche d’une règle', () => {
    it('attend au moins un critère lisible', () => {
        assert.equal(isRuleQueryReady('de:dupont -relance'), true);
        assert.equal(isRuleQueryReady('   '), false);
        // Un mot-clé qui attend encore sa valeur ne dit rien à chercher.
        assert.equal(isRuleQueryReady('de:'), false);
        assert.equal(isRuleQueryReady('avant:hier'), false);
    });

    it('ne reproche rien à un champ vide, et dit ce qu’elle n’a pas compris', () => {
        assert.equal(ruleQueryIssue(''), null);
        assert.equal(ruleQueryIssue('de:dupont'), null);
        assert.ok(ruleQueryIssue('avant:hier'));
    });
});

describe('les règles par dossier', () => {
    it('suit l’ordre de l’arbre, nomme le dossier par son chemin, et garde l’ordre de création', () => {
        const groups = groupRules([rule(1, 4), rule(2, 3), rule(3, 4), rule(4, 2)], FOLDERS);
        assert.deepEqual(
            groups.map((group) => [group.label, group.rules.map((r) => r.id)]),
            [
                ['Clients', [4]],
                ['Clients / Dupont', [2]],
                ['Lettres', [1, 3]]
            ]
        );
    });

    it('ferme la liste par les règles dont le dossier a quitté la boîte', () => {
        const groups = groupRules([rule(1, null), rule(2, 4), rule(3, 99)], FOLDERS);
        assert.deepEqual(
            groups.map((group) => [group.folderId, group.label, group.rules.map((r) => r.id)]),
            [
                [4, 'Lettres', [2]],
                [null, ORPHAN_RULES_LABEL, [1, 3]]
            ]
        );
    });

    it('compte ce qui range dans chaque dossier, sans les orphelines', () => {
        const counts = ruleCounts([rule(1, 4), rule(2, 4), rule(3, 2), rule(4, null)]);
        assert.deepEqual(
            [...counts],
            [
                [4, 2],
                [2, 1]
            ]
        );
    });
});

describe('la phrase de ce qui va se passer', () => {
    const create = { mode: 'create', target: 'Clients', markRead: false } as const;

    it('demande un dossier tant qu’aucun n’est choisi', () => {
        assert.equal(
            ruleEffect({ ...create, target: null, existing: null }),
            'Choisissez le dossier où ranger les messages qui correspondent.'
        );
        assert.equal(
            ruleEffect({ mode: 'edit', target: null, markRead: false, enabled: true }),
            'Cette règle n’a plus de dossier : choisissez-en un pour qu’elle range à nouveau.'
        );
    });

    it('compte ce qui part tout de suite, au singulier comme au pluriel', () => {
        assert.equal(
            ruleEffect({ ...create, existing: { folder: 'Réception', count: 12, truncated: false } }),
            'Les 12 messages trouvés dans « Réception » partent tout de suite dans « Clients », puis chaque nouveau message de la boîte de réception qui correspond.'
        );
        assert.equal(
            ruleEffect({ ...create, existing: { folder: 'Réception', count: 1, truncated: false } }),
            'Le message trouvé dans « Réception » part tout de suite dans « Clients », puis chaque nouveau message de la boîte de réception qui correspond.'
        );
    });

    it('ne donne pas pour exact un compte plafonné ou périmé', () => {
        assert.equal(
            ruleEffect({ ...create, existing: { folder: 'Réception', count: 200, truncated: true } }),
            'Les messages trouvés dans « Réception », plus de 200, partent tout de suite dans « Clients », puis chaque nouveau message de la boîte de réception qui correspond.'
        );
        assert.equal(
            ruleEffect({ ...create, existing: { folder: 'Réception', count: null, truncated: false } }),
            'Les messages de « Réception » qui correspondent partent tout de suite dans « Clients », puis chaque nouveau message de la boîte de réception qui correspond.'
        );
    });

    it('ne promet aucun départ quand rien ne correspond, ni quand le dossier est celui de la recherche', () => {
        assert.equal(
            ruleEffect({ ...create, existing: { folder: 'Réception', count: 0, truncated: false } }),
            'Aucun message de « Réception » ne correspond pour l’instant. Chaque nouveau message de la boîte de réception qui correspond sera rangé dans « Clients ».'
        );
        assert.equal(
            ruleEffect({ ...create, existing: null }),
            'Chaque nouveau message de la boîte de réception qui correspond sera rangé dans « Clients ».'
        );
    });

    it('dit que les messages arrivent lus', () => {
        assert.equal(
            ruleEffect({ ...create, markRead: true, existing: { folder: 'Réception', count: 3, truncated: false } }),
            'Les 3 messages trouvés dans « Réception » partent tout de suite dans « Clients », puis chaque nouveau message de la boîte de réception qui correspond. Tous y arrivent marqués comme lus.'
        );
        assert.equal(
            ruleEffect({ mode: 'edit', target: 'Clients', markRead: true, enabled: true }),
            'Chaque nouveau message de la boîte de réception qui correspond est rangé dans « Clients », marqué comme lu.'
        );
    });

    it('dit qu’une règle en pause ne range rien', () => {
        assert.equal(
            ruleEffect({ mode: 'edit', target: 'Clients', markRead: true, enabled: false }),
            'Cette règle est en pause : elle ne range rien.'
        );
    });
});

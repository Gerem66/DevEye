import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { MailMessageSummary } from '../contracts/domain';
import { parseMailQuery, type MailQuery } from '../contracts/query';

import { isEnvelopeExact, matchesLocally, toImapSearches } from './search';

/**
 * Ce que l'enveloppe en cache sait dire d'une recherche, et ce qu'on demande
 * au serveur de mail. La jambe locale ne doit jamais dire oui à tort : un
 * résultat faux s'afficherait, et une règle rangerait le mauvais message.
 */

function query(text: string): MailQuery {
    const parsed = parseMailQuery(text);
    assert.deepEqual(parsed.issues, []);
    return parsed.query;
}

const MESSAGE: MailMessageSummary = {
    id: 1,
    accountId: 1,
    folderId: 1,
    uid: 10,
    subject: 'Réunion de chantier',
    from: { name: 'Élodie Dupont', address: 'elodie@exemple.fr' },
    to: [{ name: null, address: 'moi@exemple.fr' }],
    // 15 mars 2026, midi, heure universelle.
    date: Date.UTC(2026, 2, 15, 12) / 1000,
    flags: { seen: false, flagged: true, answered: false, draft: false },
    hasAttachments: true,
    snippet: 'Voici le compte rendu.'
};

const matches = (text: string): boolean => matchesLocally(query(text), MESSAGE);

describe('la jambe locale de la recherche', () => {
    it('cherche un mot partout, sans casse ni accents', () => {
        assert.ok(matches('reunion'));
        assert.ok(matches('ELODIE chantier'));
        assert.ok(matches('"compte rendu"'));
        assert.ok(!matches('reunion devis'));
    });

    it('un mot-clé ne regarde que son champ', () => {
        assert.ok(matches('de:dupont'));
        assert.ok(matches('de:elodie@exemple.fr objet:chantier à:moi@'));
        assert.ok(!matches('objet:dupont'));
        assert.ok(!matches('de:chantier'));
        assert.ok(matches('contenu:"compte rendu"'));
    });

    it('n’exclut que sur ce que l’enveloppe tient en entier', () => {
        assert.ok(matches('-de:martin -objet:devis'));
        assert.ok(!matches('-de:dupont'));
        assert.ok(!matches('-objet:reunion'));
        // Le mot pourrait être dans le corps, le destinataire en copie : pas de oui à l'aveugle.
        assert.ok(!matches('-devis'));
        assert.ok(!matches('-à:compta'));
        assert.ok(!matches('-contenu:devis'));
    });

    it('juge l’état, les pièces jointes et la période', () => {
        assert.ok(matches('est:nonlu est:marqué avec:pj'));
        assert.ok(!matches('est:lu'));
        assert.ok(!matches('-est:marqué'));
        assert.ok(!matches('-avec:pj'));
        assert.ok(matches('après:2026-03-15 avant:2026-03-16'));
        assert.ok(!matches('après:2026-03-16'));
        assert.ok(!matches('avant:2026-03-15'));
        assert.ok(matches('avant:2026-03-16 reunion'));
    });

    it('dit quand l’enveloppe suffit à juger', () => {
        assert.ok(isEnvelopeExact(query('de:dupont -objet:devis est:nonlu avec:pj avant:2026-01-01')));
        assert.ok(!isEnvelopeExact(query('de:dupont devis')));
        assert.ok(!isEnvelopeExact(query('à:compta')));
        assert.ok(!isEnvelopeExact(query('-contenu:devis')));
    });
});

describe('la recherche en clés IMAP', () => {
    it('une clé par critère de texte, l’état et la période sur chacune', () => {
        assert.deepEqual(toImapSearches(query('de:dupont -objet:devis est:nonlu après:2026-01-01 avant:2026-02-01')), [
            {
                seen: false,
                sentSince: new Date('2026-01-01T00:00:00Z'),
                sentBefore: new Date('2026-02-01T00:00:00Z'),
                from: 'dupont'
            },
            {
                seen: false,
                sentSince: new Date('2026-01-01T00:00:00Z'),
                sentBefore: new Date('2026-02-01T00:00:00Z'),
                not: { subject: 'devis' }
            }
        ]);
    });

    it('un mot cherche dans tous les champs, un destinataire aussi en copie, tels que tapés', () => {
        assert.deepEqual(toImapSearches(query('Réunion -à:compta')), [
            {
                or: [
                    { subject: 'Réunion' },
                    { from: 'Réunion' },
                    { to: 'Réunion' },
                    { cc: 'Réunion' },
                    { body: 'Réunion' }
                ]
            },
            { not: { or: [{ to: 'compta' }, { cc: 'compta' }] } }
        ]);
    });

    it('sans critère de texte, une seule clé ; les pièces jointes n’en ont pas', () => {
        assert.deepEqual(toImapSearches(query('est:marqué')), [{ flagged: true }]);
        assert.deepEqual(toImapSearches(query('avec:pj')), [{ all: true }]);
    });

    it('borne à une plage d’UID', () => {
        assert.deepEqual(toImapSearches(query('contenu:devis'), { fromUid: 12, toUid: 16 }), [
            { uid: '12:16', body: 'devis' }
        ]);
        assert.deepEqual(toImapSearches(query('avec:pj'), { fromUid: 7, toUid: 7 }), [{ uid: '7:7' }]);
    });
});

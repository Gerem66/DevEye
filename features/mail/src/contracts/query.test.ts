import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
    formatMailQuery,
    insertQueryPrefix,
    MAIL_QUERY_MAX_CRITERIA,
    MAIL_QUERY_OPERATORS,
    parseMailQuery,
    parseQueryDay,
    queryDayStart,
    queryHasToggle,
    setQueryPeriod,
    toggleQueryState,
    type MailQuery
} from './query';

const NONE: MailQuery = { texts: [], seen: null, flagged: null, hasAttachment: null, after: null, before: null };

/** La recherche lue, quand rien n'y est reproché. */
function read(text: string): MailQuery {
    const parsed = parseMailQuery(text);
    assert.deepEqual(parsed.issues, [], `« ${text} » ne devrait rien se voir reprocher`);
    return parsed.query;
}

describe('la syntaxe de la recherche', () => {
    it('des mots nus cherchent partout, tous à la fois', () => {
        assert.deepEqual(read('  facture   Dupont '), {
            ...NONE,
            texts: [
                { field: 'any', value: 'facture', negated: false },
                { field: 'any', value: 'Dupont', negated: false }
            ]
        });
    });

    it('les guillemets tiennent une expression, seule ou derrière un mot-clé', () => {
        assert.deepEqual(read('"bon de commande" objet:"relance n°2"').texts, [
            { field: 'any', value: 'bon de commande', negated: false },
            { field: 'subject', value: 'relance n°2', negated: false }
        ]);
        // Un guillemet resté ouvert court jusqu'au bout : on est en train de taper.
        assert.deepEqual(read('de:"Jean Dup').texts, [{ field: 'from', value: 'Jean Dup', negated: false }]);
    });

    it('les mots-clés se lisent en français comme en anglais, sans casse ni accents', () => {
        const fields = (text: string) => read(text).texts.map((t) => `${t.field}=${t.value}`);
        assert.deepEqual(fields('de:a à:b objet:c contenu:d'), ['from=a', 'to=b', 'subject=c', 'body=d']);
        assert.deepEqual(fields('from:a to:b subject:c body:d'), ['from=a', 'to=b', 'subject=c', 'body=d']);
        assert.deepEqual(fields('DE:a A:b Sujet:c CORPS:d'), ['from=a', 'to=b', 'subject=c', 'body=d']);
    });

    it('un `-` exclut un mot, une expression ou un champ', () => {
        assert.deepEqual(read('-lettre -"offre spéciale" -de:pub').texts, [
            { field: 'any', value: 'lettre', negated: true },
            { field: 'any', value: 'offre spéciale', negated: true },
            { field: 'from', value: 'pub', negated: true }
        ]);
    });

    it('un préfixe inconnu reste un mot, et un mot-clé sans valeur ne dit rien', () => {
        assert.deepEqual(read('re:devis https://exemple.fr/a').texts, [
            { field: 'any', value: 're:devis', negated: false },
            { field: 'any', value: 'https://exemple.fr/a', negated: false }
        ]);
        assert.equal(parseMailQuery('de: objet:"" -').empty, false);
        assert.deepEqual(read('de: objet:""').texts, []);
        assert.equal(parseMailQuery('de:   ').empty, true);
        assert.equal(parseMailQuery('   ').empty, true);
    });

    it('l’état et les pièces jointes, dans les deux langues, et leur contraire', () => {
        assert.equal(read('est:nonlu').seen, false);
        assert.equal(read('is:unread').seen, false);
        assert.equal(read('est:lu').seen, true);
        assert.equal(read('-est:lu').seen, false);
        assert.equal(read('est:marqué').flagged, true);
        assert.equal(read('EST:Marque').flagged, true);
        assert.equal(read('-is:starred').flagged, false);
        assert.equal(read('avec:pj').hasAttachment, true);
        assert.equal(read('-has:attachment').hasAttachment, false);
    });

    it('les dates en deux écritures ; « pas avant » dit « à partir de »', () => {
        assert.deepEqual(read('après:2026-01-01 avant:30/06/2026'), {
            ...NONE,
            after: '2026-01-01',
            before: '2026-06-30'
        });
        assert.equal(read('depuis:1/2/2026').after, '2026-02-01');
        assert.equal(read('before:2026/3/9').before, '2026-03-09');
        assert.equal(read('-avant:2026-05-01').after, '2026-05-01');
        assert.equal(read('-après:2026-05-01').before, '2026-05-01');
    });

    it('une valeur illisible derrière un mot-clé connu est dite, sans rien inventer', () => {
        const messages = (text: string) =>
            parseMailQuery(text).issues.map((issue) => `${issue.token} > ${issue.message}`);
        assert.deepEqual(messages('avant:hier'), ['avant:hier > Date illisible : écrivez 2026-06-30 ou 30/06/2026.']);
        assert.equal(parseMailQuery('avant:hier').query.before, null);
        assert.match(messages('après:2026-02-30')[0], /Date illisible/);
        assert.match(messages('est:urgent')[0], /nonlu, lu et marqué/);
        assert.match(messages('avec:photo')[0], /pj/);
        assert.match(messages('après:2026-06-01 avant:2026-06-01')[0], /période est vide/);
        const many = Array.from({ length: MAIL_QUERY_MAX_CRITERIA + 1 }, (_, i) => `m${i}`).join(' ');
        assert.match(messages(many)[0], /Trop de critères/);
    });

    it('chaque exemple de l’aide se lit sans reproche et dit quelque chose', () => {
        for (const operator of MAIL_QUERY_OPERATORS) {
            const parsed = parseMailQuery(operator.example);
            assert.deepEqual(parsed.issues, [], operator.example);
            assert.equal(parsed.empty, false, operator.example);
            assert.ok(operator.example.startsWith(`${operator.keyword}:`), operator.example);
        }
    });

    it('la forme de référence se relit à l’identique', () => {
        const text =
            '-"a b" de:"Jean Dupont" objet:x:y "re:z" -- est:lu -est:marqué -avec:pj depuis:1/2/2026 avant:2026-03-01';
        const query = read(text);
        assert.equal(
            formatMailQuery(query),
            '-"a b" de:"Jean Dupont" objet:"x:y" "re:z" -"-" est:lu -est:marqué -avec:pj après:2026-02-01 avant:2026-03-01'
        );
        assert.deepEqual(read(formatMailQuery(query)), query);
    });
});

describe('les jours', () => {
    it('ne rend qu’un jour du calendrier', () => {
        assert.equal(parseQueryDay('2026-02-28'), '2026-02-28');
        assert.equal(parseQueryDay('29/02/2028'), '2028-02-29');
        assert.equal(parseQueryDay('29/02/2026'), null);
        assert.equal(parseQueryDay('2026-13-01'), null);
        assert.equal(parseQueryDay('0099-01-01'), null);
        assert.equal(parseQueryDay('demain'), null);
        assert.equal(queryDayStart('1970-01-02'), 86400);
    });
});

describe('les gestes de la barre de filtres', () => {
    it('insère un mot-clé au curseur, détaché de ses voisins', () => {
        assert.deepEqual(insertQueryPrefix('', 0, 'de:'), { text: 'de:', caret: 3 });
        assert.deepEqual(insertQueryPrefix('facture', 7, 'de:'), { text: 'facture de:', caret: 11 });
        assert.deepEqual(insertQueryPrefix('facture ', 8, '-'), { text: 'facture -', caret: 9 });
        assert.deepEqual(insertQueryPrefix('facture devis', 7, 'objet:'), { text: 'facture objet: devis', caret: 14 });
        assert.deepEqual(insertQueryPrefix('abc', 99, 'à:'), { text: 'abc à:', caret: 6 });
    });

    it('bascule un filtre d’état sans toucher au reste', () => {
        assert.equal(toggleQueryState('facture', 'unread'), 'facture est:nonlu');
        assert.equal(toggleQueryState('facture est:nonlu', 'unread'), 'facture');
        // Ce qui disait le contraire s'en va : deux écritures ne se contredisent pas.
        assert.equal(toggleQueryState('est:lu  facture', 'unread'), 'facture est:nonlu');
        assert.equal(toggleQueryState('is:unread est:marqué', 'flagged'), 'is:unread');
        assert.equal(toggleQueryState('"a  b" de:x', 'attachment'), '"a  b" de:x avec:pj');
        assert.equal(queryHasToggle(read('is:unread'), 'unread'), true);
        assert.equal(queryHasToggle(read('est:lu'), 'unread'), false);
    });

    it('pose une période à la place de l’ancienne, même illisible, et l’efface', () => {
        assert.equal(
            setQueryPeriod('facture avant:hier après:2020-01-01', { after: '2026-01-01', before: null }),
            'facture après:2026-01-01'
        );
        assert.equal(
            setQueryPeriod('depuis:2020-01-01 facture', { after: '2026-01-01', before: '2026-02-01' }),
            'facture après:2026-01-01 avant:2026-02-01'
        );
        assert.equal(setQueryPeriod('facture -avant:2026-01-01', { after: null, before: null }), 'facture');
    });
});

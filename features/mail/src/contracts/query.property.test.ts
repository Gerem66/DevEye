import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import fc from 'fast-check';

import {
    formatMailQuery,
    insertQueryPrefix,
    MAIL_QUERY_OPERATORS,
    parseMailQuery,
    parseQueryDay,
    queryHasToggle,
    setQueryPeriod,
    toggleQueryState,
    type MailQuery,
    type MailQueryToggle
} from './query';

/**
 * La recherche est du texte tapé, et plus tard celui d'une règle enregistrée :
 * rien n'en garantit la forme. Ces propriétés tirent des recherches au hasard,
 * faites de vrais morceaux de syntaxe autant que de bruit.
 */

const keyword = fc.constantFrom(
    ...MAIL_QUERY_OPERATORS.flatMap((op) => [op.keyword, ...op.aliases]),
    're',
    'https',
    ''
);
const value = fc.oneof(
    fc.constantFrom(
        'lu',
        'nonlu',
        'marqué',
        'pj',
        'hier',
        '2026-06-30',
        '30/06/2026',
        '2026-02-30',
        '31-12-1999',
        '',
        '"',
        '""',
        '"a b"',
        '"a b',
        '-',
        ':'
    ),
    fc.string({ maxLength: 8 }),
    fc.string({ unit: 'grapheme', maxLength: 6 })
);
const piece = fc.oneof(
    fc
        .tuple(fc.constantFrom('', '-', '--'), keyword, fc.constantFrom(':', '', ' :', ': '), value)
        .map((p) => p.join('')),
    // Un mot-clé entre guillemets n'en est plus un : c'est un mot qui porte un deux-points.
    fc.tuple(fc.constantFrom('', '-'), keyword, value).map(([dash, k, v]) => `${dash}"${k}:${v.replaceAll('"', '')}"`),
    fc.string({ maxLength: 10 }),
    fc.constantFrom(' ', '  ', '\t', '\n', '\u00a0', '"', '-', ':')
);
const queryText = fc.array(piece, { maxLength: 24, size: 'max' }).map((pieces) => pieces.join(' '));

const TOGGLES: MailQueryToggle[] = ['unread', 'flagged', 'attachment'];

/** La recherche sans ce que le filtre `toggle` y écrit. */
function without(query: MailQuery, toggle: MailQueryToggle): MailQuery {
    if (toggle === 'unread') return { ...query, seen: null };
    return toggle === 'flagged' ? { ...query, flagged: null } : { ...query, hasAttachment: null };
}

describe('la syntaxe de la recherche, sur des textes tirés au hasard', () => {
    it('ne lève jamais, et ne rend que des critères qui disent quelque chose', () => {
        fc.assert(
            fc.property(queryText, (text) => {
                const { query, issues, empty } = parseMailQuery(text);
                for (const criterion of query.texts) {
                    assert.notEqual(criterion.value, '');
                    assert.equal(criterion.value, criterion.value.trim());
                    assert.ok(!criterion.value.includes('"'));
                }
                for (const day of [query.after, query.before]) {
                    if (day !== null) assert.match(day, /^\d{4}-\d{2}-\d{2}$/);
                }
                for (const issue of issues) assert.notEqual(issue.message, '');
                if (empty) assert.equal(formatMailQuery(query), '');
            })
        );
    });

    it('la forme de référence se relit à l’identique', () => {
        fc.assert(
            fc.property(queryText, (text) => {
                const { query } = parseMailQuery(text);
                const again = parseMailQuery(formatMailQuery(query));
                assert.deepEqual(again.query, query);
                // Une recherche déjà en forme de référence ne bouge plus.
                assert.equal(formatMailQuery(again.query), formatMailQuery(query));
            })
        );
    });

    it('basculer un filtre le retourne, et lui seul', () => {
        fc.assert(
            fc.property(queryText, fc.constantFrom(...TOGGLES), (text, toggle) => {
                const before = parseMailQuery(text).query;
                const after = parseMailQuery(toggleQueryState(text, toggle)).query;
                assert.equal(queryHasToggle(after, toggle), !queryHasToggle(before, toggle));
                assert.deepEqual(without(after, toggle), without(before, toggle));
                // Deux bascules depuis un filtre posé : retour au même point.
                const twice = parseMailQuery(toggleQueryState(toggleQueryState(text, toggle), toggle)).query;
                assert.equal(queryHasToggle(twice, toggle), queryHasToggle(before, toggle));
            })
        );
    });

    it('poser une période ne change qu’elle, et l’effacer n’en laisse rien', () => {
        fc.assert(
            fc.property(queryText, (text) => {
                const before = parseMailQuery(text).query;
                const set = parseMailQuery(setQueryPeriod(text, { after: '2026-01-01', before: '2026-02-01' }));
                assert.deepEqual(set.query, { ...before, after: '2026-01-01', before: '2026-02-01' });
                const cleared = parseMailQuery(setQueryPeriod(text, { after: null, before: null }));
                assert.deepEqual(cleared.query, { ...before, after: null, before: null });
                assert.ok(!cleared.issues.some((issue) => /Date illisible|période/.test(issue.message)));
            })
        );
    });

    it('un jour n’est lu que s’il est au calendrier, dans ses quatre écritures', () => {
        const daysIn = (year: number, month: number): number =>
            month === 2
                ? year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
                    ? 29
                    : 28
                : [4, 6, 9, 11].includes(month)
                  ? 30
                  : 31;
        fc.assert(
            fc.property(
                fc.integer({ min: 1960, max: 2110 }),
                fc.integer({ min: 0, max: 14 }),
                fc.integer({ min: 0, max: 33 }),
                (year, month, day) => {
                    const real = year >= 1970 && month >= 1 && month <= 12 && day >= 1 && day <= daysIn(year, month);
                    const two = (n: number) => String(n).padStart(2, '0');
                    const expected = real ? `${year}-${two(month)}-${two(day)}` : null;
                    for (const written of [
                        `${year}-${two(month)}-${two(day)}`,
                        `${year}/${month}/${day}`,
                        `${two(day)}/${two(month)}/${year}`,
                        `${day}-${month}-${year}`
                    ]) {
                        assert.equal(parseQueryDay(written), expected, written);
                    }
                }
            )
        );
    });

    it('insérer un mot-clé garde le reste et pose le curseur juste derrière lui', () => {
        fc.assert(
            fc.property(
                queryText,
                fc.nat(300),
                fc.constantFrom('de:', 'à:', 'objet:', 'contenu:', '-'),
                (text, at, prefix) => {
                    const result = insertQueryPrefix(text, at, prefix);
                    assert.equal(result.text.slice(result.caret - prefix.length, result.caret), prefix);
                    const cut = Math.min(at, text.length);
                    assert.ok(result.text.startsWith(text.slice(0, cut)));
                    assert.ok(result.text.endsWith(text.slice(cut)));
                }
            )
        );
    });
});

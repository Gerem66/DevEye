import assert from 'node:assert/strict';
import { test } from 'node:test';
import { render, screen } from '@testing-library/react';

import { MAIL_QUERY_OPERATORS, parseMailQuery } from '../contracts/query';
import { SearchHelp } from './searchHelp';

/**
 * L'aide ne doit rien promettre que l'analyseur ne tienne : chaque exemple
 * qu'elle montre est relu par lui.
 */

test('montre un exemple par mot-clé, et chacun se lit sans reproche', () => {
    render(<SearchHelp />);
    for (const operator of MAIL_QUERY_OPERATORS) {
        assert.ok(screen.getByText(operator.example), operator.example);
        assert.ok(screen.getByText(operator.help), operator.help);
    }
    const examples = [...document.querySelectorAll('code')].map((code) => code.textContent ?? '');
    assert.ok(examples.length > MAIL_QUERY_OPERATORS.length);
    for (const example of examples) {
        const parsed = parseMailQuery(example);
        assert.deepEqual(parsed.issues, [], example);
        assert.equal(parsed.empty, false, example);
    }
});

test('les mots-clés anglais annoncés sont bien ceux de la table', () => {
    render(<SearchHelp />);
    const note = screen.getByText(/Les mots-clés anglais fonctionnent aussi/).textContent ?? '';
    const announced = note.match(/[a-z]+:/g) ?? [];
    assert.equal(announced.length, MAIL_QUERY_OPERATORS.length);
    for (const keyword of announced) {
        assert.ok(
            MAIL_QUERY_OPERATORS.some((operator) => operator.aliases.includes(keyword.slice(0, -1))),
            keyword
        );
    }
});

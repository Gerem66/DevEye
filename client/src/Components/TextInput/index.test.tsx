import assert from 'node:assert/strict';
import { test } from 'node:test';
import { render, screen } from '@testing-library/react';

import TextInput from './index';

test('le message d’un champ se lit sous lui, et le champ y renvoie', () => {
    render(<TextInput aria-label='Adresse' defaultValue='x' error='Cette adresse ne se lit pas.' />);
    const field = screen.getByLabelText<HTMLInputElement>('Adresse');
    const message = screen.getByRole('alert');

    assert.equal(message.textContent, 'Cette adresse ne se lit pas.');
    assert.ok(field.classList.contains('input-error'));
    assert.equal(field.getAttribute('aria-invalid'), 'true');
    assert.equal(field.getAttribute('aria-describedby'), message.id);
});

test('« invalid » rougit le champ sans rien écrire : l’écran porte son propre message', () => {
    render(<TextInput aria-label='Adresse' defaultValue='x' invalid />);
    const field = screen.getByLabelText<HTMLInputElement>('Adresse');

    assert.ok(field.classList.contains('input-error'));
    assert.equal(field.getAttribute('aria-invalid'), 'true');
    assert.ok(!screen.queryByRole('alert'));
});

test('sans erreur, ni rouge ni message, et la description de l’appelant reste la sienne', () => {
    render(<TextInput aria-label='Adresse' defaultValue='x' error='' aria-describedby='aide' />);
    const field = screen.getByLabelText<HTMLInputElement>('Adresse');

    assert.equal(field.classList.contains('input-error'), false);
    assert.equal(field.getAttribute('aria-invalid'), null);
    assert.equal(field.getAttribute('aria-describedby'), 'aide');
    assert.ok(!screen.queryByRole('alert'));
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { render, screen } from '@testing-library/react';

import PlainHttpNotice from './index';

const serving = (kind: 'webcrypto' | 'pure') => () => Promise.resolve({ kind });

test('ne dit rien quand la page a les fonctions de chiffrement du navigateur', async () => {
    const { container } = render(<PlainHttpNotice provider={serving('webcrypto')} />);
    await Promise.resolve();
    assert.equal(container.textContent, '');
});

test('servie en http, dit ce que le navigateur n’a plus et conseille le https', async () => {
    render(<PlainHttpNotice className='note' provider={serving('pure')} />);
    const notice = await screen.findByText(/ouverte en http/);
    assert.ok(notice.textContent?.includes('Ouvrez DevEye en https'));
    assert.equal(notice.className, 'note');
});

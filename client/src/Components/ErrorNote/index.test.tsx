import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { setFeedbackEnabled } from '@/stores/feedbackEnabled';
import { onOpenReportRequest } from '@/stores/reportRequest';
import ErrorNote from './index';

/**
 * Le signalement ne s'offre que là où il sert : sur un refus que la personne
 * ne sait pas réparer, et sur un serveur qui les accepte.
 */

afterEach(() => setFeedbackEnabled(false));

test('un refus sans code offre le signalement, amorcé par sa phrase', async () => {
    setFeedbackEnabled(true);
    const primed: (string | null)[] = [];
    const release = onOpenReportRequest((context) => primed.push(context));
    render(<ErrorNote note={{ message: 'Le serveur a échoué.', code: null }} />);

    await userEvent.setup().click(screen.getByRole('button', { name: 'Signaler' }));
    release();

    assert.deepEqual(primed, ['Le serveur a échoué.']);
});

test('un refus qui se suffit n’offre rien à signaler', () => {
    setFeedbackEnabled(true);
    render(<ErrorNote note={{ message: 'Date invalide.', code: 'validation' }} />);

    assert.equal(screen.getByRole('alert').textContent, 'Date invalide.');
    assert.ok(!screen.queryByRole('button', { name: 'Signaler' }));
});

test('un serveur qui n’accepte pas les signalements ne les offre pas', () => {
    render(<ErrorNote note={{ message: 'Le serveur a échoué.', code: null }} />);

    assert.ok(!screen.queryByRole('button', { name: 'Signaler' }));
});

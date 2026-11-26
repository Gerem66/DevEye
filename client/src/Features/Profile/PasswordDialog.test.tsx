import assert from 'node:assert/strict';
import { test } from 'node:test';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { ApiError } from '@/api/http';
import { WsError } from '@/api/ws';
import { PasswordDialog } from './PasswordDialog';

const CURRENT = 'correct horse battery staple';
const NEXT = 'un autre mot de passe';

/** Remplit les trois champs, dans l'ordre de l'écran. */
async function fill(current: string, next: string, confirm = next): Promise<void> {
    const user = userEvent.setup();
    const fields = [...document.querySelectorAll<HTMLInputElement>('input[type=password]')];
    assert.equal(fields.length, 3);
    await user.type(fields[0], current);
    await user.type(fields[1], next);
    await user.type(fields[2], confirm);
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
}

function open(change: (current: string, next: string) => Promise<void>): void {
    render(<PasswordDialog open onClose={() => {}} change={change} />);
}

test('le changement part avec les deux mots de passe, et la fenêtre dit que c’est fait', async () => {
    const calls: [string, string][] = [];
    open((current, next) => {
        calls.push([current, next]);
        return Promise.resolve();
    });
    await screen.findByText('Mot de passe actuel');

    await fill(CURRENT, NEXT);

    assert.ok(await screen.findByText('Votre mot de passe a été modifié.'));
    assert.deepEqual(calls, [[CURRENT, NEXT]]);
});

test('un mot de passe actuel faux se dit de la même façon, que le refus vienne du déverrouillage ou de la requête', async () => {
    for (const refusal of [new WsError('auth_invalid', 'Mot de passe incorrect'), new ApiError('auth_invalid', 'x')]) {
        const { unmount } = render(<PasswordDialog open onClose={() => {}} change={() => Promise.reject(refusal)} />);
        await screen.findByText('Mot de passe actuel');
        await fill('faux mot de passe', NEXT);
        assert.ok(await screen.findByText('Mot de passe actuel incorrect.'));
        unmount();
    }
});

test('des clés du compte qui changent pendant l’opération se disent avec le message du serveur', async () => {
    open(() => Promise.reject(new ApiError('conflict', 'Les clés de chiffrement de ce compte ont changé : réessayez')));
    await screen.findByText('Mot de passe actuel');

    await fill(CURRENT, NEXT);

    assert.ok(await screen.findByText('Les clés de chiffrement de ce compte ont changé : réessayez'));
});

test('rien ne part tant que la saisie ne tient pas', async () => {
    let sent = 0;
    open(() => {
        sent += 1;
        return Promise.resolve();
    });
    await screen.findByText('Mot de passe actuel');

    await fill(CURRENT, NEXT, 'autre chose');
    assert.ok(await screen.findByText('La confirmation ne correspond pas.'));
    assert.equal(sent, 0);
});

test('un nouveau mot de passe identique à l’actuel est refusé sur place', async () => {
    let sent = 0;
    open(() => {
        sent += 1;
        return Promise.resolve();
    });
    await screen.findByText('Mot de passe actuel');

    await fill(CURRENT, CURRENT);
    assert.ok(await screen.findByText(/doit être différent de l'actuel/));
    assert.equal(sent, 0);
});

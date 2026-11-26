import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SecrecyStatus } from '@deveye/types';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import type { sessionKeyOf } from '@/crypto/sessionKey';
import { ensureUnlocked, getSecrecy, holdForLoginUnlock, UnlockCancelledError } from '@/stores/secrecy';
import { fakeServer, Refusal } from '@/test/fakeServer';
import SecrecyGate from './SecrecyGate';

const server = fakeServer();

const PASSWORD = 'correct horse battery staple';
const SESSION_KEY = 'zkxByWiEe9FcGqiFZqaI6tDDj-IhxLzuI7tWwPRsaYo';

const LOCKED: SecrecyStatus = {
    enabled: true,
    unlocked: false,
    recoveryEnabled: false,
    kdf: { scheme: 'session', salt: 'AAECAwQFBgcICQoLDA0ODw', memoryKiB: 65_536, iterations: 3, parallelism: 1 },
    reAuthInterval: null,
    unlockedUntil: null
};
const UNLOCKED: SecrecyStatus = { ...LOCKED, unlocked: true, unlockedUntil: Date.now() + 60_000 };

/**
 * La dérivation, de papier : le harnais n'a ni worker ni WebCrypto utilisable,
 * et `crypto/sessionKey.test.ts` tient le vrai calcul. Elle note de quoi la clé
 * a été tirée.
 */
const derived: [string, string][] = [];
const derive: typeof sessionKeyOf = (password, kdf) => {
    derived.push([password, kdf.salt]);
    return Promise.resolve(password === PASSWORD ? SESSION_KEY : 'A'.repeat(43));
};

/** Une session verrouillée, l'invite montée, et une action qui attend le déverrouillage. */
async function locked(): Promise<{ waiting: Promise<'ouverte' | Error>; field: HTMLInputElement }> {
    server.on('secrecy.status', () => ({ status: LOCKED }));
    await server.connect();
    await waitFor(() => assert.equal(getSecrecy().enabled, true));
    render(<SecrecyGate derive={derive} />);
    const waiting = ensureUnlocked().then(
        () => 'ouverte' as const,
        (error: Error) => error
    );
    return { waiting, field: await screen.findByPlaceholderText<HTMLInputElement>('Mot de passe') };
}

const flagged = (field: HTMLInputElement): boolean => field.classList.contains('input-error');

test('seule la clé de session part, une fois, et l’invite se ferme sur ce qui attendait', async () => {
    const user = userEvent.setup();
    const { waiting, field } = await locked();
    let answer!: (output: { status: SecrecyStatus }) => void;
    server.on('secrecy.unlock', () => new Promise((resolve) => (answer = resolve)));

    await user.type(field, `${PASSWORD}{Enter}`);
    // Tant que le serveur n'a pas répondu, ni Entrée ni le bouton ne renvoient rien.
    const busy = await screen.findByRole<HTMLButtonElement>('button', { name: 'Déverrouillage…' });
    assert.equal(busy.disabled, true);
    await user.keyboard('{Enter}');
    answer({ status: UNLOCKED });

    assert.equal(await waiting, 'ouverte');
    // Le mot de passe n'a pas quitté le navigateur : ce qui est parti en est tiré, sous le sel du compte.
    assert.deepEqual(server.calls('secrecy.unlock'), [{ sessionKey: SESSION_KEY }]);
    assert.deepEqual(derived.at(-1), [PASSWORD, 'AAECAwQFBgcICQoLDA0ODw']);
    await waitFor(() => assert.ok(!screen.queryByRole('dialog')));
    assert.equal(getSecrecy().unlocked, true);
});

test('un mot de passe refusé s’efface du champ, et l’invite reste ouverte', async () => {
    const user = userEvent.setup();
    const { waiting, field } = await locked();
    server.on('secrecy.unlock', () => {
        throw new Refusal('auth_invalid');
    });

    await user.type(field, 'faux{Enter}');

    assert.ok(await screen.findByText('Mot de passe incorrect'));
    assert.ok(flagged(field));
    assert.equal(field.value, '');
    assert.equal(getSecrecy().unlocked, false);
    assert.ok(screen.getByRole('dialog'));

    await user.click(screen.getByRole('button', { name: 'Annuler' }));
    assert.ok((await waiting) instanceof UnlockCancelledError);
    assert.equal(server.calls('secrecy.unlock').length, 1);
});

test('ce qui demande l’étage gardé pendant le déverrouillage de la connexion l’attend, sans invite', async () => {
    let status = LOCKED;
    server.on('secrecy.status', () => ({ status }));
    await server.connect();
    await waitFor(() => assert.equal(getSecrecy().enabled, true));
    render(<SecrecyGate derive={derive} />);

    // La connexion vient d'aboutir : le navigateur déverrouille de lui-même.
    let done!: () => void;
    holdForLoginUnlock(new Promise<void>((resolve) => (done = resolve)));
    const waiting = ensureUnlocked().then(() => 'ouverte' as const);

    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(!screen.queryByRole('dialog'));

    status = UNLOCKED;
    done();
    assert.equal(await waiting, 'ouverte');
    assert.ok(!screen.queryByRole('dialog'));
    assert.deepEqual(server.calls('secrecy.unlock'), []);
});

test('si ce déverrouillage échoue, l’invite reprend la main', async () => {
    server.on('secrecy.status', () => ({ status: LOCKED }));
    await server.connect();
    await waitFor(() => assert.equal(getSecrecy().enabled, true));
    render(<SecrecyGate derive={derive} />);

    holdForLoginUnlock(Promise.reject(new Error('worker indisponible')));
    const waiting = ensureUnlocked().catch((error: Error) => error);

    assert.ok(await screen.findByRole('dialog'));
    await userEvent.setup().click(screen.getByRole('button', { name: 'Annuler' }));
    assert.ok((await waiting) instanceof UnlockCancelledError);
});

test('un compte d’avant la clé de session envoie son mot de passe, pour la dernière fois', async () => {
    const user = userEvent.setup();
    server.on('secrecy.status', () => ({ status: { ...LOCKED, kdf: { scheme: 'legacy' } } }));
    await server.connect();
    await waitFor(() => assert.equal(getSecrecy().enabled, true));
    render(<SecrecyGate derive={derive} />);
    const waiting = ensureUnlocked();
    server.on('secrecy.unlock', () => ({ status: UNLOCKED }));

    await user.type(await screen.findByPlaceholderText('Mot de passe'), `${PASSWORD}{Enter}`);

    await waiting;
    assert.deepEqual(server.calls('secrecy.unlock'), [{ password: PASSWORD }]);
});

test('une panne du serveur efface aussi le champ, sans accuser le mot de passe', async () => {
    const user = userEvent.setup();
    const { waiting, field } = await locked();
    server.on('secrecy.unlock', () => {
        throw new Refusal('internal', 'boom');
    });

    await user.type(field, 'correct horse{Enter}');

    assert.ok(await screen.findByText(/Le déverrouillage a échoué/));
    assert.equal(field.value, '');
    assert.equal(flagged(field), false);

    await user.click(screen.getByRole('button', { name: 'Annuler' }));
    assert.ok((await waiting) instanceof UnlockCancelledError);
});

test('sans mot de passe, rien ne part', async () => {
    const user = userEvent.setup();
    const { waiting, field } = await locked();

    await user.click(screen.getByRole('button', { name: 'Déverrouiller' }));

    assert.ok(await screen.findByText('Mot de passe requis'));
    assert.ok(flagged(field));
    assert.deepEqual(server.calls('secrecy.unlock'), []);

    await user.click(screen.getByRole('button', { name: 'Annuler' }));
    assert.ok((await waiting) instanceof UnlockCancelledError);
});

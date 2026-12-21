import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SecrecyStatus } from '@deveye/types';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { closeRecoveryCode, recoveryCodeOutcome, showRecoveryCode, useRecoveryCodeNotice } from '@/stores/recoveryCode';
import { Refusal } from '@/test/fakeServer';
import RecoveryCodeDialog from './RecoveryCodeDialog';

const CODE = 'K7H2-9QXM-4ZPT-RW8N';
const STATUS = { enabled: true } as SecrecyStatus;

const button = (name: string): HTMLButtonElement => screen.getByRole<HTMLButtonElement>('button', { name });
const closed = (): Promise<void> => waitFor(() => assert.ok(!screen.queryByRole('dialog')));

test('un code déjà posé se montre, et ne se quitte que par « J’ai noté mon code »', async () => {
    const user = userEvent.setup();
    let done = 0;
    render(<RecoveryCodeDialog />);
    assert.ok(!screen.queryByRole('dialog'));

    showRecoveryCode({ reason: 'enabled', code: CODE, replaces: false, onDone: () => (done += 1) });
    assert.ok(await screen.findByText(CODE));
    assert.ok(screen.getByText(/le seul moyen de retrouver vos données/));
    // Ni croix, ni Annuler, ni Échap : un code qu'on n'a pas noté ne se retrouve pas.
    assert.ok(!screen.queryByRole('button', { name: 'Annuler' }));
    assert.ok(!screen.queryByRole('button', { name: 'Fermer' }));
    await user.keyboard('{Escape}');
    assert.ok(screen.getByText(CODE));

    await user.click(button('J’ai noté mon code'));
    await closed();
    assert.equal(done, 1);
});

test('un code que personne n’a demandé n’est posé qu’à la confirmation, et l’ancien vaut jusque-là', async () => {
    const user = userEvent.setup();
    let commits = 0;
    let finish!: (status: SecrecyStatus) => void;
    render(<RecoveryCodeDialog />);
    showRecoveryCode({
        reason: 'renewal',
        code: CODE,
        replaces: true,
        commit: () => {
            commits += 1;
            return new Promise((resolve) => (finish = resolve));
        }
    });

    assert.ok(await screen.findByText('Votre code de récupération change'));
    assert.ok(screen.getByText(/L’ancien reste valable tant que vous n’avez pas confirmé/));
    assert.ok(!screen.queryByRole('button', { name: 'Plus tard' }));
    assert.equal(commits, 0);

    await user.click(button('J’ai noté mon code'));
    // Tant que le serveur n'a pas répondu, un second clic ne pose rien de plus.
    const busy = await screen.findByRole<HTMLButtonElement>('button', { name: 'Enregistrement…' });
    assert.equal(busy.disabled, true);
    await user.click(busy);
    finish(STATUS);

    await closed();
    assert.equal(commits, 1);
});

test('si le code ne se pose pas, la fenêtre le dit, garde le code, et laisse remettre à plus tard', async () => {
    const user = userEvent.setup();
    let attempts = 0;
    render(<RecoveryCodeDialog />);
    showRecoveryCode({
        reason: 'renewal',
        code: CODE,
        replaces: true,
        commit: () => {
            attempts += 1;
            return attempts === 1 ? Promise.reject(new Refusal('internal', 'boom')) : Promise.resolve(STATUS);
        }
    });
    await user.click(await screen.findByRole('button', { name: 'J’ai noté mon code' }));

    assert.ok(await screen.findByText(/Le code n’a pas pu être enregistré/));
    assert.ok(screen.getByText(CODE));
    assert.ok(button('Plus tard'));

    // Un second essai passe : la fenêtre se ferme sur un code posé.
    await user.click(button('J’ai noté mon code'));
    await closed();
    assert.equal(attempts, 2);
});

test('« Plus tard » referme sans rien poser', async () => {
    const user = userEvent.setup();
    let done = 0;
    render(<RecoveryCodeDialog />);
    showRecoveryCode({
        reason: 'renewal',
        code: CODE,
        replaces: true,
        commit: () => Promise.reject(new Refusal('conflict', 'clés changées')),
        onDone: () => (done += 1)
    });
    await user.click(await screen.findByRole('button', { name: 'J’ai noté mon code' }));
    await user.click(await screen.findByRole('button', { name: 'Plus tard' }));

    await closed();
    assert.equal(done, 0);
});

test('un code que personne n’a demandé dit pourquoi il change, et ce qui reste fermé d’ici là', async () => {
    render(<RecoveryCodeDialog />);
    const commit = (): Promise<SecrecyStatus> => Promise.resolve(STATUS);
    showRecoveryCode({ reason: 'renewal', code: CODE, replaces: true, serverDrawn: true, commit });
    assert.ok(await screen.findByText(/sont maintenant créés par votre appareil/));
    assert.ok(screen.getByText(/ce qui est chiffré dans votre navigateur reste fermé d’ici là/));

    showRecoveryCode({ reason: 'renewal', code: CODE, replaces: true, serverDrawn: false, commit });
    assert.ok(
        await screen.findByText(/une nouvelle clé de chiffrement, que votre code de récupération actuel ne connaît pas/)
    );
    assert.ok(screen.getByText(/ce qui est chiffré dans votre navigateur reste fermé d’ici là/));
    closeRecoveryCode();
    await closed();
});

test('ce qui attend le code apprend qu’il est posé, ou remis à plus tard', async () => {
    const user = userEvent.setup();
    render(<RecoveryCodeDialog />);
    showRecoveryCode({ reason: 'renewal', code: CODE, replaces: true, commit: () => Promise.resolve(STATUS) });
    const posed = recoveryCodeOutcome();
    await user.click(await screen.findByRole('button', { name: 'J’ai noté mon code' }));
    assert.equal(await posed, 'posed');
    await closed();

    showRecoveryCode({
        reason: 'renewal',
        code: CODE,
        replaces: true,
        commit: () => Promise.reject(new Refusal('internal', 'boom'))
    });
    const left = recoveryCodeOutcome();
    await user.click(await screen.findByRole('button', { name: 'J’ai noté mon code' }));
    await user.click(await screen.findByRole('button', { name: 'Plus tard' }));
    assert.equal(await left, 'left');
    await closed();
});

test('un code demandé depuis les réglages s’annule : l’actuel reste', async () => {
    const user = userEvent.setup();
    let commits = 0;
    render(<RecoveryCodeDialog />);
    showRecoveryCode({
        reason: 'asked',
        code: CODE,
        replaces: true,
        commit: () => {
            commits += 1;
            return Promise.resolve(STATUS);
        }
    });

    assert.ok(await screen.findByText(/Il remplacera l’actuel dès que vous aurez confirmé/));
    assert.ok(screen.getByText('Nouveau code de récupération'));
    await user.click(button('Annuler'));
    await closed();
    assert.equal(commits, 0);
});

test('un premier code demandé dit qu’il servira dès la confirmation', async () => {
    render(<RecoveryCodeDialog />);
    showRecoveryCode({ reason: 'asked', code: CODE, replaces: false, commit: () => Promise.resolve(STATUS) });
    assert.ok(await screen.findByText(/servira dès que vous aurez confirmé/));
    assert.ok(screen.getByText('Code de récupération'));
    closeRecoveryCode();
    await closed();
});

test('le bouton Copier dit si la copie a pris', async () => {
    const user = userEvent.setup();
    render(<RecoveryCodeDialog />);
    showRecoveryCode({ reason: 'enabled', code: CODE, replaces: false });
    await user.click(await screen.findByRole('button', { name: 'Copier' }));
    assert.ok(await screen.findByRole('button', { name: /^(Copié|Copie impossible)$/ }));
    closeRecoveryCode();
    await closed();
});

test('la fenêtre suit le magasin : une déconnexion la referme', async () => {
    function Probe() {
        return <output>{useRecoveryCodeNotice()?.reason ?? 'rien'}</output>;
    }
    render(
        <>
            <RecoveryCodeDialog />
            <Probe />
        </>
    );
    showRecoveryCode({ reason: 'enabled', code: CODE, replaces: false });
    assert.ok(await screen.findByText('enabled'));
    closeRecoveryCode();
    assert.ok(await screen.findByText('rien'));
    await closed();
});

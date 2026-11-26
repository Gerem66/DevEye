import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SecrecyStatus } from '@deveye/types';
import type { AesKey, SecretKeys } from '@deveye/types/crypto';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { WsError } from '@/api/ws';
import { RecoveryCodeDialog } from '@/Components/RecoveryCodeDialog';
import { closeRecoveryCode } from '@/stores/recoveryCode';
import { SecurityDialog, type SecurityGestures } from './SecurityDialog';

const PASSWORD = 'correct horse battery staple';
const CODE = 'K7H2-9QXM-4ZPT-RW8N';
const KEYS: SecretKeys = { sessionKey: 'A'.repeat(43), kek: { provider: 'pure' } as AesKey };
const STATUS = { enabled: true } as SecrecyStatus;

/** Les gestes, de papier : chacun note ce qu'il a reçu. `keys/account.test.ts` tient les vrais. */
function gestures(over: Partial<SecurityGestures> = {}) {
    const calls: [string, ...unknown[]][] = [];
    const all: SecurityGestures = {
        enable: (_conn, password, withRecovery) => {
            calls.push(['enable', password, withRecovery]);
            return Promise.resolve({ status: STATUS, keys: KEYS, recoveryCode: withRecovery ? CODE : null });
        },
        disable: (_conn, password) => {
            calls.push(['disable', password]);
            return Promise.resolve({ ...STATUS, enabled: false });
        },
        unlock: (_conn, password) => {
            calls.push(['unlock', password]);
            return Promise.resolve(KEYS);
        },
        prepareCode: (_conn, own) => {
            calls.push(['prepareCode', own]);
            return Promise.resolve({
                code: CODE,
                commit: () => {
                    calls.push(['commit']);
                    return Promise.resolve(STATUS);
                }
            });
        },
        keep: (instanceId, keys) => {
            calls.push(['keep', instanceId, keys]);
            return Promise.resolve();
        },
        ...over
    };
    return { all, calls };
}

interface Opened {
    calls: [string, ...unknown[]][];
    changed: () => number;
    closedDialog: () => number;
}

function open(
    props: { enabled: boolean; intent?: 'toggle' | 'recovery'; hasRecovery?: boolean },
    over: Partial<SecurityGestures> = {}
): Opened {
    const { all, calls } = gestures(over);
    let changed = 0;
    let closed = 0;
    render(
        <>
            <SecurityDialog
                open
                enabled={props.enabled}
                intent={props.intent ?? 'toggle'}
                hasRecovery={props.hasRecovery ?? false}
                onClose={() => (closed += 1)}
                onChanged={() => (changed += 1)}
                gestures={all}
            />
            <RecoveryCodeDialog />
        </>
    );
    return { calls, changed: () => changed, closedDialog: () => closed };
}

/** Le champ du mot de passe, une fois la fenêtre montée. */
async function field(): Promise<HTMLInputElement> {
    await screen.findByRole('dialog');
    const input = document.querySelector<HTMLInputElement>('input[type=password]');
    assert.ok(input);
    return input;
}

test('allumer : le code que l’appareil vient de tirer se montre une fois, et l’onglet prend la clé neuve', async () => {
    const user = userEvent.setup();
    const { calls, changed, closedDialog } = open({ enabled: false });

    await user.type(await field(), PASSWORD);
    await user.click(screen.getByRole('button', { name: 'Activer' }));

    assert.ok(await screen.findByText(CODE));
    assert.deepEqual(calls, [
        ['enable', PASSWORD, true],
        ['keep', null, KEYS]
    ]);
    assert.deepEqual([changed(), closedDialog()], [1, 1]);
    closeRecoveryCode();
});

test('allumer sans code : rien à montrer', async () => {
    const user = userEvent.setup();
    const { calls, closedDialog } = open({ enabled: false });

    await user.type(await field(), PASSWORD);
    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Activer' }));

    await waitFor(() => assert.equal(closedDialog(), 1));
    assert.deepEqual(calls[0], ['enable', PASSWORD, false]);
    assert.ok(!screen.queryByText(CODE));
});

test('un mot de passe refusé reste sous le champ, et rien ne change', async () => {
    const user = userEvent.setup();
    const { changed, closedDialog } = open(
        { enabled: false },
        { enable: () => Promise.reject(new WsError('auth_invalid', 'Mot de passe incorrect')) }
    );

    await user.type(await field(), 'faux{Enter}');

    assert.ok(await screen.findByText('Mot de passe incorrect.'));
    assert.deepEqual([changed(), closedDialog()], [0, 0]);
});

test('sans mot de passe, aucun geste ne part', async () => {
    const user = userEvent.setup();
    const { calls } = open({ enabled: true });

    await user.click(await screen.findByRole('button', { name: 'Désactiver' }));

    assert.ok(await screen.findByText('Mot de passe requis.'));
    assert.deepEqual(calls, []);
});

test('éteindre : le geste part avec le mot de passe saisi, et la fenêtre se ferme', async () => {
    const user = userEvent.setup();
    const { calls, changed, closedDialog } = open({ enabled: true });

    await user.type(await field(), `${PASSWORD}{Enter}`);

    await waitFor(() => assert.equal(closedDialog(), 1));
    assert.deepEqual(calls, [['disable', PASSWORD]]);
    assert.equal(changed(), 1);
});

test('un nouveau code se montre avant d’être posé : il ne remplace l’actuel qu’à la confirmation', async () => {
    const user = userEvent.setup();
    const { calls, changed } = open({ enabled: true, intent: 'recovery', hasRecovery: true });

    await user.type(await field(), PASSWORD);
    await user.click(screen.getByRole('button', { name: 'Créer le code' }));

    assert.ok(await screen.findByText(CODE));
    assert.ok(screen.getByText(/Il remplacera l’actuel dès que vous aurez confirmé/));
    assert.deepEqual(calls, [
        ['unlock', PASSWORD],
        ['prepareCode', KEYS]
    ]);
    assert.equal(changed(), 0);

    await user.click(screen.getByRole('button', { name: 'J’ai noté mon code' }));
    await waitFor(() => assert.equal(changed(), 1));
    assert.deepEqual(calls.at(-1), ['commit']);
});

test('un compte dont le chiffrement vient d’être éteint ailleurs ne tire pas de code', async () => {
    const user = userEvent.setup();
    const { calls } = open({ enabled: true, intent: 'recovery' }, { unlock: () => Promise.resolve(null) });

    await user.type(await field(), `${PASSWORD}{Enter}`);

    assert.ok(await screen.findByText(/n'est pas activé/));
    assert.deepEqual(calls, []);
});

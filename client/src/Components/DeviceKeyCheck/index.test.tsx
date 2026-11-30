import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { trustedDeviceKey } from '@/agentChannel/deviceKey';
import { confirmDeviceKey, pinOf, resetPins } from '@/agentChannel/pins';
import { WsError } from '@/api/ws';
import { fakeServer } from '@/test/fakeServer';
import DeviceKeyCheck from './index';

const server = fakeServer();

const DEVICE = '11111111-1111-4111-8111-111111111111';
/** Deux clés et leurs empreintes, telles que l'agent les affiche (`agent/src/device_key.rs`). */
const KEY_A = 'EyxEK+AQ+9V+cmAzKKp25x/MwVA6riGTJ9FNnJmT9HI=';
const PRINT_A = 'P3KT-HT88-UHH3-WK24-Q3YP';
const KEY_B = 'hSDwCYkwp1R0i33ctD73Wg2/Og0mOBr066SpjqqbTmo=';
const PRINT_B = '4SLQ-RSZN-3PF7-VH66-QN7G';

const announces = (publicKey: string | null): void =>
    server.on('agent.deviceKey', ({ deviceId }) => ({ deviceId, publicKey }));

const compared = (): HTMLElement | null => screen.queryByRole('button', { name: 'J’ai comparé sur la machine' });

beforeEach(() => resetPins());

test('une clé vue pour la première fois se montre par son empreinte, sans rien affirmer', async () => {
    await server.connect();
    announces(KEY_A);
    render(<DeviceKeyCheck deviceId={DEVICE} />);

    assert.ok(await screen.findByText(PRINT_A));
    assert.ok(screen.getByText(/À comparer avec celle que la machine affiche/));
    assert.deepEqual(pinOf(DEVICE), { key: KEY_A, verified: false });

    const button = compared();
    assert.ok(button);
    await userEvent.click(button);
    assert.ok(await screen.findByText('Comparée sur la machine'));
    assert.ok(!compared());
    assert.deepEqual(pinOf(DEVICE), { key: KEY_A, verified: true });
});

test('une clé qui n’est plus celle retenue alerte, et rien ne se scelle pour elle avant « J’ai comparé »', async () => {
    await server.connect();
    confirmDeviceKey(DEVICE, KEY_A);
    announces(KEY_B);
    render(<DeviceKeyCheck deviceId={DEVICE} />);

    assert.ok(await screen.findByText(PRINT_B));
    assert.match(screen.getByRole('alert').textContent ?? '', /plus la clé que ce navigateur connaissait/);
    await assert.rejects(trustedDeviceKey(DEVICE), (e) => e instanceof WsError && e.code === 'conflict');
    assert.deepEqual(pinOf(DEVICE), { key: KEY_A, verified: true });

    const button = compared();
    assert.ok(button);
    await userEvent.click(button);
    assert.ok(await screen.findByText('Comparée sur la machine'));
    assert.ok(!screen.queryByRole('alert'));
    assert.equal(await trustedDeviceKey(DEVICE), KEY_B);
});

test('un agent qui n’a pas annoncé de clé laisse la place au repli, et il n’y a rien pour quoi sceller', async () => {
    await server.connect();
    announces(null);
    render(<DeviceKeyCheck deviceId={DEVICE} title={false} fallback='aucune (agent à mettre à jour)' />);

    assert.ok(await screen.findByText('aucune (agent à mettre à jour)'));
    assert.ok(!compared());
    assert.equal(await trustedDeviceKey(DEVICE), null);
    assert.equal(pinOf(DEVICE), null);
});

test('sceller pour une machine jamais vue retient sa clé', async () => {
    await server.connect();
    announces(KEY_A);
    assert.equal(await trustedDeviceKey(DEVICE), KEY_A);
    assert.deepEqual(pinOf(DEVICE), { key: KEY_A, verified: false });
});

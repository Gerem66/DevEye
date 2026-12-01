import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { render, screen, waitFor } from '@testing-library/react';

import { confirmDeviceKey, resetPins } from '@/agentChannel/pins';
import { fakeServer } from '@/test/fakeServer';
import DeviceChannelNote from './index';

const server = fakeServer();

const DEVICE = '11111111-1111-4111-8111-111111111111';
const KEY_A = 'EyxEK+AQ+9V+cmAzKKp25x/MwVA6riGTJ9FNnJmT9HI=';
const KEY_B = 'hSDwCYkwp1R0i33ctD73Wg2/Og0mOBr066SpjqqbTmo=';

const announces = (publicKey: string | null): void =>
    server.on('agent.deviceKey', ({ deviceId }) => ({ deviceId, publicKey }));

beforeEach(() => resetPins());

test('une clé jamais comparée : la mention le dit, sans promettre plus', async () => {
    await server.connect();
    announces(KEY_A);
    render(<DeviceChannelNote deviceId={DEVICE} />);

    assert.ok(await screen.findByText('Chiffré jusqu’à la machine'));
    assert.ok(screen.getByText('clé non comparée'));
});

test('une clé comparée : la mention seule, qui ouvre son explication', async () => {
    await server.connect();
    confirmDeviceKey(DEVICE, KEY_A);
    announces(KEY_A);
    render(<DeviceChannelNote deviceId={DEVICE} />);

    // Le terme du glossaire : un bouton qui annonce sa fenêtre.
    const term = await screen.findByRole('button', { name: 'Chiffré jusqu’à la machine' });
    assert.ok(term.getAttribute('aria-haspopup') === 'dialog');
    assert.ok(!screen.queryByText('clé non comparée'));
    assert.ok(!screen.queryByText('clé changée'));
});

test('une clé qui n’est plus celle retenue se signale', async () => {
    await server.connect();
    confirmDeviceKey(DEVICE, KEY_A);
    announces(KEY_B);
    render(<DeviceChannelNote deviceId={DEVICE} />);

    assert.ok(await screen.findByText('clé changée'));
});

test('un agent qui n’a pas annoncé de clé : rien n’est promis', async () => {
    await server.connect();
    let asked = false;
    server.on('agent.deviceKey', ({ deviceId }) => {
        asked = true;
        return { deviceId, publicKey: null };
    });
    const { container } = render(<DeviceChannelNote deviceId={DEVICE} />);

    await waitFor(() => assert.ok(asked));
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(container.textContent, '');
});

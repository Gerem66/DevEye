import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LIVE_CHANGED_EVENT, type SecrecyStatus } from '@deveye/types';
import { waitFor } from '@testing-library/react';

import { fakeServer } from '@/test/fakeServer';
import { getSecrecy, onSecrecyModeChange, refreshSecrecyStatus } from './secrecy';

const server = fakeServer();

const OFF: SecrecyStatus = {
    enabled: false,
    unlocked: false,
    recoveryEnabled: false,
    kdf: null,
    recovery: null,
    reAuthInterval: null,
    unlockedUntil: null
};
const OPEN: SecrecyStatus = {
    ...OFF,
    enabled: true,
    unlocked: true,
    kdf: { scheme: 'session', salt: 'AAECAwQFBgcICQoLDA0ODw', memoryKiB: 65_536, iterations: 3, parallelism: 1 },
    unlockedUntil: Date.now() + 60_000
};

test('un changement de mode se dit une fois, dans les deux sens, et jamais à une simple relecture', async () => {
    server.on('secrecy.status', () => ({ status: OPEN }));
    await server.connect();
    await waitFor(() => assert.equal(getSecrecy().unlocked, true));
    let changes = 0;
    const stop = onSecrecyModeChange(() => changes++);
    try {
        await refreshSecrecyStatus();
        assert.equal(changes, 0, 'une session qui reste ouverte ne fait rien relire');

        server.on('secrecy.status', () => ({ status: OFF }));
        await refreshSecrecyStatus();
        assert.equal(changes, 1);
        assert.deepEqual([getSecrecy().enabled, getSecrecy().unlocked], [false, true]);
        await refreshSecrecyStatus();
        assert.equal(changes, 1);

        server.on('secrecy.status', () => ({ status: OPEN }));
        await refreshSecrecyStatus();
        assert.equal(changes, 2);
    } finally {
        stop();
    }
});

test('un autre onglet du compte éteint le chiffrement : celui-ci le sait à l’annonce, sans rien demander', async () => {
    server.on('secrecy.status', () => ({ status: OPEN }));
    await server.connect();
    await waitFor(() => assert.equal(getSecrecy().enabled, true));
    let changes = 0;
    const stop = onSecrecyModeChange(() => changes++);
    try {
        server.on('secrecy.status', () => ({ status: OFF }));
        server.push(LIVE_CHANGED_EVENT, { workspaceId: 1, topics: ['account'], by: 1 });
        await waitFor(() => assert.equal(getSecrecy().enabled, false));
        assert.equal(changes, 1);
    } finally {
        stop();
    }
});

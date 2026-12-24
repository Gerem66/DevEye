import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import type { ServerStatus, User, UserRole } from '@deveye/types';
import { render, screen } from '@testing-library/react';

import { setCurrentUser } from '@/stores/currentUser';
import { DeploymentStatus } from './DeploymentStatus';

/**
 * La puce de déploiement parle à ceux qui tiennent l'instance : un compte
 * ordinaire ne la voit pas, et son navigateur ne demande même pas l'état du
 * serveur pour elle.
 */

const DETAIL = 'Agents en v0.27.2, build v0.27.1 indisponible';
const STALE: ServerStatus = {
    ready: false,
    version: '0.27.1',
    federation: false,
    statusPageUrl: null,
    tasks: [
        {
            id: 'agent-sync',
            label: 'Synchronisation des agents',
            state: 'warning',
            progress: null,
            detail: DETAIL,
            error: null
        }
    ]
};

const asked: string[] = [];
globalThis.fetch = ((input: RequestInfo | URL) => {
    asked.push(String(input));
    return Promise.resolve(new Response(JSON.stringify({ ok: true, data: STALE })));
}) as typeof fetch;

const signedInAs = (role: UserRole): void => setCurrentUser({ id: 1, role } as User);
const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

afterEach(() => setCurrentUser(null));

test('un compte ordinaire ne voit pas la puce, et ne demande pas l’état du serveur', async () => {
    signedInAs('user');
    render(<DeploymentStatus />);
    await settled();

    assert.ok(!screen.queryByRole('status'));
    assert.deepEqual(asked, []);
});

for (const role of ['moderator', 'admin'] as const) {
    test(`un compte « ${role} » lit l’avertissement en entier`, async () => {
        signedInAs(role);
        render(<DeploymentStatus />);

        assert.ok(await screen.findByText('Agents non à jour'));
        assert.ok(screen.getByText(DETAIL));
        assert.ok(asked.every((url) => url.endsWith('/api/status')));
    });
}

test('l’état déjà connu du navigateur ne se montre pas à un compte ordinaire', async () => {
    signedInAs('user');
    render(<DeploymentStatus />);
    await settled();

    assert.ok(!screen.queryByRole('status'));
});

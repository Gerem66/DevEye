import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AGENT_TARGETS, type AgentTargetsResponse, type BootTaskState } from '@deveye/types';
import { render, screen } from '@testing-library/react';
import { fakeServer } from 'deveye-sdk-client/testing';

import { DownloadAgent } from './DownloadAgent';

/**
 * Ce que la fenêtre dit du jeu d'agents suit le verdict de la synchronisation
 * du serveur : un écart arrêté se signale, un écart en cours de résorption
 * s'attend, et seul l'administrateur lit où il se répare.
 */

const server = fakeServer();

function serves(sync: BootTaskState, agentVersion: string | null = '0.27.2'): void {
    const body: AgentTargetsResponse = {
        agentVersion,
        serverVersion: '0.27.1',
        sync,
        targets: AGENT_TARGETS.map((t) => ({
            id: t.id,
            os: t.os,
            label: t.label,
            available: sync !== 'error',
            sizeBytes: sync === 'error' ? null : 1024,
            sha256: null
        }))
    };
    globalThis.fetch = (() => Promise.resolve(new Response(JSON.stringify({ ok: true, data: body })))) as typeof fetch;
}

function opened(role: 'user' | 'moderator' | 'admin'): void {
    server.account(role);
    server.workspace('personal');
    render(<DownloadAgent open onClose={() => undefined} />);
}

const page = (): string => document.body.textContent ?? '';

for (const role of ['user', 'moderator'] as const) {
    test(`une version qui ne correspond pas se signale (compte « ${role} »)`, async () => {
        serves('warning');
        opened(role);

        const banner = await screen.findByRole('alert');
        assert.equal(
            banner.textContent,
            'Les agents proposés ici ne sont pas à la bonne version (v0.27.2 au lieu de v0.27.1).'
        );
        assert.equal(page().includes('AGENT_REPO'), false);
    });
}

test('l’administrateur lit où réparer l’écart, sans bandeau à signaler', async () => {
    serves('warning');
    opened('admin');

    assert.ok(await screen.findByText(/^Agents en v0\.27\.2, alors que ce serveur est en v0\.27\.1\. Vérifiez/));
    assert.ok(!screen.queryByRole('alert'));
});

test('des agents sans version connue disent celle qui est attendue', async () => {
    serves('warning', null);
    opened('user');

    assert.equal(
        (await screen.findByRole('alert')).textContent,
        'Les agents proposés ici ne sont pas à la bonne version (v0.27.1 attendue).'
    );
});

test('aucun binaire sur le serveur : le bandeau le dit, l’administrateur lit où réparer', async (t) => {
    await t.test('compte ordinaire', async () => {
        serves('error', null);
        opened('user');

        assert.equal(
            (await screen.findByRole('alert')).textContent,
            'Aucun agent n’est disponible au téléchargement sur ce DevEye pour le moment.'
        );
    });
    await t.test('administrateur', async () => {
        serves('error', null);
        opened('admin');

        assert.ok(await screen.findByText(/^Aucun binaire d’agent sur ce serveur\. Vérifiez/));
        assert.ok(!screen.queryByRole('alert'));
    });
});

for (const sync of ['pending', 'running'] as const) {
    test(`pendant la synchronisation (${sync}), la fenêtre fait patienter sans rien offrir à signaler`, async () => {
        serves(sync, '0.27.0');
        opened('user');

        assert.ok(await screen.findByText(/^Les agents de ce DevEye se mettent à jour\./));
        assert.ok(!screen.queryByRole('alert'));
    });
}

test('un jeu à la version du serveur annonce seulement sa version', async () => {
    serves('done', '0.27.1');
    opened('user');

    assert.ok(await screen.findByText('Version de l’agent : v0.27.1'));
    assert.ok(!screen.queryByRole('alert'));
});

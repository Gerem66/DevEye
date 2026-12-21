import assert from 'node:assert/strict';
import { test } from 'node:test';
import { featureDescriptor } from '@deveye/types';
import type { ItemCarryContext } from '@deveye/types/sdk/client';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { registerClientModules } from '@/sdk/registry';
import { syncWorkspacesFromServer } from '@/stores/workspace';
import { fakeServer, Refusal } from '@/test/fakeServer';
import CopyItem from './CopyItem';

/**
 * « Copier vers » et « Changer d'espace », pour un élément que la source lit
 * et pour celui que le client de son module porte lui-même (`byClient`).
 */

const server = fakeServer();

const carried: ItemCarryContext[] = [];
let carry: (ctx: ItemCarryContext) => Promise<string> = async () => '12';

registerClientModules([
    {
        manifest: { ...featureDescriptor('whiteboard'), category: 'work', resources: [], commands: [] },
        client: {
            Widget: () => null,
            Full: () => null,
            carryItem: (ctx) => {
                carried.push(ctx);
                return carry(ctx);
            }
        }
    }
]);

const space = (id: number, kind: 'personal' | 'shared', name: string) => ({
    id,
    kind,
    name,
    logo: '',
    ownerUserId: 1,
    users: [],
    features: [],
    created: 0,
    planPaused: false,
    pausedMemberIds: []
});

/** Le champ, depuis l'espace personnel « Perso », avec l'espace partagé « Atelier » à côté. */
async function mount(opts: { leave?: boolean; byClient?: boolean; arrival?: 'client' | 'open' } = {}) {
    carried.length = 0;
    carry = async () => '12';
    const gone = { count: 0 };
    server.on('share.copyPlan', () => ({
        label: null,
        tier: opts.byClient === false ? 'open' : 'client',
        blockers: [],
        drops: [],
        carries: [],
        byClient: opts.byClient ?? true
    }));
    server.on('share.copyTarget', (_input: unknown, frame: { workspaceId?: number }) => ({
        workspaceName: frame.workspaceId === 2 ? 'Atelier' : 'Perso',
        tier: opts.arrival ?? 'open',
        blockers: []
    }));
    syncWorkspacesFromServer([space(1, 'personal', 'Perso'), space(2, 'shared', 'Atelier')], 1, {
        isOwner: true,
        capabilities: [],
        features: [],
        itemOverrides: []
    });
    await server.connect();
    render(
        <CopyItem
            feature='whiteboard'
            itemId='7'
            itemLabel='Plan de table'
            leave={opts.leave}
            onGone={() => {
                gone.count += 1;
            }}
        />
    );
    return gone;
}

async function choose(user: ReturnType<typeof userEvent.setup>, verb: 'Copier' | 'Déplacer', name: string) {
    await user.click(screen.getByRole('button', { name: new RegExp(`^${verb} ce tableau vers`) }));
    const offered = screen.getAllByRole('option').map((option) => option.textContent ?? '');
    await user.click(screen.getByRole('option', { name }));
    await user.click(screen.getByRole('button', { name: `${verb}…` }));
    return offered;
}

test('déplace un élément que son module porte : la confirmation dit ce qui change, puis la fiche se referme', async () => {
    const gone = await mount({ leave: true });
    const user = userEvent.setup();
    // On ne déplace pas un élément là où il est déjà.
    assert.deepEqual(await choose(user, 'Déplacer', 'Atelier'), ['Atelier']);
    await screen.findByText(/quittera cet espace/);
    screen.getByText(/ses membres pourront lire\s+ce tableau, et le serveur aussi/);
    assert.equal(carried.length, 0);

    await user.click(screen.getByRole('button', { name: 'Déplacer' }));
    await waitFor(() => assert.equal(gone.count, 1));
    const [ctx] = carried;
    assert.ok(ctx);
    assert.equal(ctx.itemId, '7');
    assert.deepEqual(ctx.to, { instanceId: null, workspaceId: 2 });
    assert.equal(ctx.leave, true);
    // Un espace partagé n'a pas de clés de navigateur : rien à sceller là-bas.
    assert.equal(ctx.there, null);
    // La source ne lit pas ce qu'elle ne sait pas ouvrir.
    assert.equal(server.calls('share.copyExport').length, 0);
});

test('copie par le module, sous les clés de l’arrivée quand elle en a, et l’élément reste', async () => {
    const gone = await mount({ arrival: 'client' });
    const user = userEvent.setup();
    assert.deepEqual(await choose(user, 'Copier', 'Perso (cet espace)'), ['Perso (cet espace)', 'Atelier']);
    await screen.findByText(/reste ici/);
    await user.click(screen.getByRole('button', { name: 'Copier' }));
    await screen.findByText('Une copie de ce tableau est maintenant dans « Perso ».');
    const [ctx] = carried;
    assert.ok(ctx);
    assert.deepEqual(ctx.to, { instanceId: null, workspaceId: 1 });
    assert.equal(ctx.leave, false);
    assert.equal(ctx.there, ctx.here);
    assert.equal(gone.count, 0);
});

test('dit le refus du module, et la fiche reste ouverte', async () => {
    const gone = await mount({ leave: true });
    carry = async () => {
        throw Object.assign(new Error('Les tableaux chiffrés sont désactivés là-bas.'), { code: 'conflict' });
    };
    const user = userEvent.setup();
    await choose(user, 'Déplacer', 'Atelier');
    await user.click(await screen.findByRole('button', { name: 'Déplacer' }));
    await screen.findByText('Les tableaux chiffrés sont désactivés là-bas.');
    assert.equal(gone.count, 0);
});

test('un élément que la source lit ne change pas d’espace par ce chemin', async () => {
    await mount({ leave: true, byClient: false });
    const user = userEvent.setup();
    await choose(user, 'Déplacer', 'Atelier');
    await screen.findByText('Ce tableau ne change pas d’espace par ce chemin.');
    assert.ok(!screen.queryByRole('button', { name: 'Déplacer' }));
    assert.equal(carried.length, 0);
});

test('un élément que la source lit se copie par elle, sans passer par le module', async () => {
    await mount({ byClient: false });
    server.on('share.copyExport', () => {
        throw new Refusal('validation', 'Cet élément ne se copie pas.');
    });
    const user = userEvent.setup();
    await choose(user, 'Copier', 'Atelier');
    await user.click(await screen.findByRole('button', { name: 'Copier' }));
    await screen.findByText('Cet élément ne se copie pas.');
    assert.equal(server.calls('share.copyExport').length, 1);
    assert.equal(carried.length, 0);
});

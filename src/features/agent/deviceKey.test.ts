import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { FeatureError, type FeatureContext } from '../_define';
import { agentDeviceKeyFeature } from './deviceKey';

/**
 * La clé publique d'un appareil ne se donne que pour un appareil que
 * l'appelant voit : son espace, puis ce que son rôle n'y masque pas.
 */

const KEYED = '11111111-1111-4111-8111-111111111111';
const UNKEYED = '22222222-2222-4222-8222-222222222222';
const ELSEWHERE = '33333333-3333-4333-8333-333333333333';
const KEY = `${'K'.repeat(43)}=`;

const rows = [
    { id: KEYED, workspace_id: 1, device_key: KEY },
    { id: UNKEYED, workspace_id: 1, device_key: null },
    { id: ELSEWHERE, workspace_id: 2, device_key: KEY }
];

function context(hidden: readonly string[] = []): FeatureContext {
    return {
        workspaceId: 1,
        db: {
            devices: {
                findVisible: async (id: string, workspaceId: number) =>
                    rows.find((r) => r.id === id && r.workspace_id === workspaceId) ?? null
            }
        },
        assertItem: async (_feature: string, id: string) => {
            if (hidden.includes(id)) throw new FeatureError('not_found', 'Appareil introuvable');
        }
    } as unknown as FeatureContext;
}

const notFound = (e: unknown): boolean => e instanceof FeatureError && e.code === 'not_found';

describe('agent.deviceKey', () => {
    it('rend la clé annoncée, `null` tant que l’agent n’en a pas', async () => {
        const ctx = context();
        assert.deepEqual(await agentDeviceKeyFeature.handler(ctx, { deviceId: KEYED }), {
            deviceId: KEYED,
            publicKey: KEY
        });
        assert.deepEqual(await agentDeviceKeyFeature.handler(ctx, { deviceId: UNKEYED }), {
            deviceId: UNKEYED,
            publicKey: null
        });
    });

    it('ne rend rien d’un appareil d’un autre espace, ni d’un appareil que le rôle masque', async () => {
        await assert.rejects(agentDeviceKeyFeature.handler(context(), { deviceId: ELSEWHERE }), notFound);
        await assert.rejects(agentDeviceKeyFeature.handler(context([KEYED]), { deviceId: KEYED }), notFound);
    });

    it('déclare l’appareil qu’elle vise, pour que le droit par élément s’y applique', () => {
        assert.deepEqual(agentDeviceKeyFeature.access, { feature: 'devices', level: 'read', item: 'deviceId' });
    });
});

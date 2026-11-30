import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DeviceRow } from '@deveye/types';

import { handleHello } from './connect';
import type { AgentSession } from './session';

/**
 * La clé publique qu'un agent annonce dans son hello : rangée la première
 * fois, laissée telle quelle par un agent qui n'en dit rien, et bruyante quand
 * elle change, parce que ce qui était scellé pour l'ancienne est perdu.
 */

const DEVICE = '11111111-1111-4111-8111-111111111111';
const KEY_A = `${'A'.repeat(43)}=`;
const KEY_B = `${'B'.repeat(43)}=`;

function session(held: string | null) {
    const row = { id: DEVICE, name: 'Portable', workspace_id: 7, device_key: held } as DeviceRow;
    const audits: string[] = [];
    const changed: string[] = [];
    const notified: number[] = [];
    const s = {
        socket: { send: () => undefined },
        db: {
            devices: {
                setAgentVersion: async () => undefined,
                setAgentTarget: async () => undefined,
                findById: async () => row,
                setDeviceKey: async (_id: string, key: string) => {
                    row.device_key = key;
                }
            }
        },
        hooks: {
            onDeviceKeyChanged: (deviceId: string) => {
                changed.push(deviceId);
            }
        },
        live: { changed: (workspaceId: number) => notified.push(workspaceId) },
        audit: { record: (line: { action: string }) => audits.push(line.action) },
        logger: { warn: () => undefined, info: () => undefined },
        ownerId: 1,
        ip: '10.0.0.1',
        // L'instantané de la connexion : un second hello ne doit pas s'y fier.
        device: { ...row }
    } as unknown as AgentSession;
    const hello = (deviceKey?: string) => handleHello(s, { agentVersion: '99.0.0', deviceKey });
    return { row, audits, changed, notified, hello };
}

describe('agent.hello : la clé de l’appareil', () => {
    it('range la première clé sans bruit, et prévient les écrans de l’espace', async () => {
        const s = session(null);
        await s.hello(KEY_A);
        assert.equal(s.row.device_key, KEY_A);
        assert.deepEqual([s.audits, s.changed], [[], []]);
        assert.deepEqual(s.notified, [7]);
    });

    it('laisse la clé rangée quand l’agent n’en annonce pas, ou annonce la même', async () => {
        const s = session(KEY_A);
        await s.hello();
        await s.hello(KEY_A);
        assert.equal(s.row.device_key, KEY_A);
        assert.deepEqual([s.audits, s.changed, s.notified], [[], [], []]);
    });

    it('une autre clé remplace la première, entre au journal et prévient les modules, une fois', async () => {
        const s = session(KEY_A);
        await s.hello(KEY_B);
        await s.hello(KEY_B);
        assert.equal(s.row.device_key, KEY_B);
        assert.deepEqual(s.audits, ['device.keyChanged']);
        assert.deepEqual(s.changed, [DEVICE]);
    });

    it('deux clés qui ne diffèrent que par la casse sont deux clés', async () => {
        const s = session(KEY_A);
        await s.hello(KEY_A.toLowerCase());
        assert.deepEqual(s.changed, [DEVICE]);
    });
});

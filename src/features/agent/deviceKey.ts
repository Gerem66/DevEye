import { agentDeviceKey } from '@deveye/types';

import { authorizeDevice } from '@/agent/authorize';
import { defineFeature, type FeatureDefinition } from '../_define';

/**
 * La clé publique qu'un appareil a annoncée, pour sceller quelque chose à cette
 * machine seule. Elle n'a rien de secret, mais ne se donne que pour un appareil
 * que l'appelant voit.
 */
export const agentDeviceKeyFeature: FeatureDefinition<
    typeof agentDeviceKey.command,
    typeof agentDeviceKey.input,
    typeof agentDeviceKey.output
> = defineFeature({
    ...agentDeviceKey,
    access: { feature: 'devices', level: 'read', item: 'deviceId' },
    handler: async (ctx, input) => {
        const row = await authorizeDevice(ctx, input.deviceId);
        return { deviceId: row.id, publicKey: row.device_key };
    }
});

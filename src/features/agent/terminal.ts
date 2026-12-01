import { AGENT_TERM_CHANNEL_PROBE, AGENT_TERM_OPEN, agentTermOpen } from '@deveye/types';

import { authorizeReachableDevice } from '@/agent/authorize';
import { defineFeature, type FeatureDefinition } from '../_define';
import { openDeviceChannel } from './channel';

/**
 * Open an interactive terminal (PTY) on a device, running the agent user's shell,
 * over an encrypted channel between this connection and the agent. Needs the
 * `terminal` permission on Appareils + agent online. What is typed and what the
 * shell writes travel as `chan.data` frames this server relays and cannot read.
 * A shell belongs to the connection that opened it. A remote shell is a powerful
 * action, so the open is audited (warning).
 */
export const agentTermOpenFeature: FeatureDefinition<
    typeof agentTermOpen.command,
    typeof agentTermOpen.input,
    typeof agentTermOpen.output
> = defineFeature({
    ...agentTermOpen,
    access: { feature: 'devices', extras: ['terminal'], item: 'deviceId' },
    handler: async (ctx, input) => {
        const row = await authorizeReachableDevice(ctx, input.deviceId, { control: true });
        return openDeviceChannel(ctx, row, {
            probe: AGENT_TERM_CHANNEL_PROBE,
            extra: 'terminal',
            command: AGENT_TERM_OPEN,
            payload: {
                channelId: input.channelId,
                cols: input.cols,
                rows: input.rows,
                user: input.user,
                opening: input.opening
            },
            audit: {
                action: 'agent.terminal',
                level: 'warning',
                description: `Terminal distant ouvert : « ${row.name} »${input.user ? ` (utilisateur ${input.user})` : ''}`,
                metadata: {
                    deviceId: row.id,
                    ownerId: row.owner_id,
                    channelId: input.channelId,
                    user: input.user ?? null
                }
            }
        });
    }
});

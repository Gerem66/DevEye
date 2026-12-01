import { AGENT_TERM_CHANNEL_PROBE, AGENT_TERM_OPEN, agentTermOpen } from '@deveye/types';

import { holders } from '@/agent/audience';
import { authorizeReachableDevice } from '@/agent/authorize';
import { ChannelRefused } from '@/agent/channels';
import { parseDeviceReport } from '@/agent/mappers';
import { defineFeature, FeatureError, type FeatureDefinition } from '../_define';

/**
 * Open an interactive terminal (PTY) on a device, running the agent user's shell,
 * over an encrypted channel between this connection and the agent. Needs the
 * `terminal` permission on Appareils + agent online. The command carries the
 * browser's opening message in a signed order and returns the agent's answer;
 * what is typed and what the shell writes then travel as `chan.data` frames this
 * server relays and cannot read. A shell belongs to the connection that opened
 * it. A remote shell is a powerful action, so the open is audited (warning).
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
        if (!ctx.monitor) throw new FeatureError('conflict', 'Un terminal ne s’ouvre que depuis une page connectée');
        if (!parseDeviceReport(row.report_json)?.agent?.probes.includes(AGENT_TERM_CHANNEL_PROBE)) {
            throw new FeatureError('conflict', 'Agent trop ancien pour cette fonction : mettez-le à jour');
        }
        const refused = (e: unknown): never => {
            if (e instanceof ChannelRefused) throw new FeatureError('conflict', e.message);
            throw e;
        };
        let opening: Promise<string>;
        try {
            opening = ctx.monitor.openChannel({
                deviceId: row.id,
                workspaceId: ctx.workspaceId,
                audience: holders('terminal'),
                command: AGENT_TERM_OPEN,
                payload: {
                    channelId: input.channelId,
                    cols: input.cols,
                    rows: input.rows,
                    user: input.user,
                    opening: input.opening
                }
            });
        } catch (e) {
            return refused(e);
        }
        // L'ordre est parti : la machine a pu ouvrir le shell même si sa réponse se perd.
        ctx.audit({
            action: 'agent.terminal',
            level: 'warning',
            description: `Terminal distant ouvert : « ${row.name} »${input.user ? ` (utilisateur ${input.user})` : ''}`,
            metadata: { deviceId: row.id, ownerId: row.owner_id, channelId: input.channelId, user: input.user ?? null }
        });
        try {
            return { answer: await opening };
        } catch (e) {
            return refused(e);
        }
    }
});

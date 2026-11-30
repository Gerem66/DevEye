import { AGENT_HELLO, isNewerVersion } from '@deveye/types';

import { appVersion } from '@/version';
import { notifyDeviceWorkspaces } from '../presence';
import { ack, type AgentSession, type PayloadOf } from './session';

/**
 * La clé publique que l'agent annonce. Un agent d'avant n'en annonce pas : celle
 * qui est rangée reste. La première se range sans bruit. Une autre que celle
 * rangée veut dire que la machine a perdu sa moitié privée : ce qui était
 * scellé pour l'ancienne ne s'ouvre plus là-bas, le journal le dit et les
 * modules l'apprennent. Comparée ici, jamais en SQL, dont la collation ignore
 * la casse.
 */
async function keepDeviceKey(s: AgentSession, announced: string | undefined): Promise<void> {
    if (announced === undefined) return;
    // Relue : l'instantané de la session date de la connexion, et un second
    // hello de la même session ne doit pas rejouer le changement.
    const held = (await s.db.devices.findById(s.device.id))?.device_key ?? null;
    if (held === announced) return;
    await s.db.devices.setDeviceKey(s.device.id, announced);
    // L'écran qui montre cette clé la relit : une clé changée s'y voit aussitôt.
    await notifyDeviceWorkspaces(s.db, s.live, s.device.id);
    if (held === null) return;
    s.audit.record({
        source: 'agent',
        category: 'device',
        action: 'device.keyChanged',
        level: 'warning',
        uid: s.ownerId,
        ip: s.ip,
        description: `La clé de l'appareil « ${s.device.name} » a changé : ce qui était chiffré pour l'ancienne ne s'ouvre plus sur cette machine`,
        metadata: { deviceId: s.device.id }
    });
    await s.hooks.onDeviceKeyChanged(s.device.id);
}

/**
 * `agent.hello` — the first frame an agent sends. Remember which agent build +
 * target is running so the UI can flag stale agents and the server can resolve the
 * right signed binary for a self-update.
 */
export async function handleHello(s: AgentSession, payload: PayloadOf<typeof AGENT_HELLO>): Promise<void> {
    try {
        await s.db.devices.setAgentVersion(s.device.id, payload.agentVersion);
        if (payload.target) await s.db.devices.setAgentTarget(s.device.id, payload.target);
        await keepDeviceKey(s, payload.deviceKey);
    } catch (e) {
        s.logger.warn({ err: (e as Error).message }, 'Failed to persist what the agent announced');
    }
    // The protocol only moves forward (no compatibility shims): an agent older
    // than the server silently drops frames it can't parse, `agent.config`
    // included. Say so once per connection.
    const server = appVersion();
    if (isNewerVersion(server, payload.agentVersion)) {
        s.logger.info(
            { cause: 'user', agentVersion: payload.agentVersion, serverVersion: server },
            'Agent older than the server — pushed config may be ignored; update this agent'
        );
    }
    ack(s, 0);
}

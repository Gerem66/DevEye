import type { DeviceRow } from '@deveye/types';

import { holders } from '@/agent/audience';
import { ChannelRefused } from '@/agent/channels';
import { parseDeviceReport } from '@/agent/mappers';
import { FeatureError, type FeatureAuditEntry, type FeatureContext } from '../_define';

/** Ce qu'une commande demande pour ouvrir un canal chiffré vers l'agent d'un appareil. */
export interface DeviceChannelOrder {
    /** La sonde que l'agent annonce quand il sait servir cet ordre sur un canal. */
    probe: string;
    /** La permission d'Appareils que le canal exige tant qu'il vit. */
    extra: string;
    /** L'ordre signé qui ouvre le canal, et ses champs. */
    command: string;
    payload: { channelId: string; opening: string } & Record<string, unknown>;
    /**
     * Ce que le geste laisse au journal, une fois l'ordre parti. Une fonction
     * en décide à ce moment-là, et ne rend rien quand le geste ne s'y note pas.
     */
    audit: FeatureAuditEntry | (() => FeatureAuditEntry | null);
}

/**
 * Ouvre un canal chiffré entre cette connexion et l'agent de `row`, déjà
 * autorisé par l'appelant, et rend la réponse de l'agent. L'ordre signé porte
 * le message d'ouverture du navigateur ; ce qui suit passe en trames
 * `chan.data` que ce serveur relaie sans pouvoir les lire. Un agent qui
 * n'annonce pas la sonde est refusé avant tout ordre.
 */
export async function openDeviceChannel(
    ctx: FeatureContext,
    row: DeviceRow,
    order: DeviceChannelOrder
): Promise<{ answer: string }> {
    if (!ctx.monitor) throw new FeatureError('conflict', 'Cette action ne se fait que depuis une page connectée');
    if (!parseDeviceReport(row.report_json)?.agent?.probes.includes(order.probe)) {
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
            audience: holders(order.extra),
            command: order.command,
            payload: order.payload
        });
    } catch (e) {
        return refused(e);
    }
    // L'ordre est parti : la machine a pu agir même si sa réponse se perd.
    const entry = typeof order.audit === 'function' ? order.audit() : order.audit;
    if (entry) ctx.audit(entry);
    try {
        return { answer: await opening };
    } catch (e) {
        return refused(e);
    }
}

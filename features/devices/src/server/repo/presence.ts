import type { PresenceEvent, PresenceRow } from '@deveye/types';
import type { SdkQueryable } from '@deveye/types/sdk/server';

/**
 * La table `device_presence`, en lecture et en purge : les transitions en
 * ligne / hors ligne de la frise. L'écriture est le fait de la socket agent
 * (`src/agent/ws.ts`), hors session.
 */
export interface PresenceRepo {
    /** Transitions within [from, to] for the device, ascending by ts. */
    query(deviceId: string, from: number, to: number): Promise<PresenceEvent[]>;
    /** Online state at `at`, carried over from the last transition before it. */
    onlineAt(deviceId: string, at: number): Promise<boolean>;
    /** Delete at most `limit` transitions of the device older than `before`. Returns transitions removed. */
    pruneBefore(deviceId: string, before: number, limit: number): Promise<number>;
}

export function presenceRepo(q: SdkQueryable): PresenceRepo {
    return {
        async query(deviceId, from, to) {
            const rows = await q.query<Pick<PresenceRow, 'ts' | 'online'>>(
                `SELECT ts, online FROM device_presence
                 WHERE device_id = ? AND ts BETWEEN ? AND ?
                 ORDER BY ts ASC
                 LIMIT 5000`,
                [deviceId, from, to]
            );
            return rows.map((row) => ({ ts: Number(row.ts), online: Number(row.online) === 1 }));
        },
        async onlineAt(deviceId, at) {
            const rows = await q.query<Pick<PresenceRow, 'online'>>(
                `SELECT online FROM device_presence
                 WHERE device_id = ? AND ts <= ?
                 ORDER BY ts DESC
                 LIMIT 1`,
                [deviceId, at]
            );
            return rows[0] ? Number(rows[0].online) === 1 : false;
        },
        async pruneBefore(deviceId, before, limit) {
            const r = await q.execute('DELETE FROM device_presence WHERE device_id = ? AND ts < ? LIMIT ?', [
                deviceId,
                before,
                limit
            ]);
            return r.affectedRows;
        }
    };
}

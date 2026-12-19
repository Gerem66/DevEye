import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { SdkQueryable } from '@deveye/types/sdk/server';

import { createRepo } from './index';

/**
 * Les requêtes de la purge : la conservation se lit à part, et chaque
 * suppression ne touche qu'une table, bornée à un appareil et à un paquet. Une
 * jointure à `devices` y verrouillerait tout l'historique et chaque appareil.
 */

interface Call {
    sql: string;
    params: unknown[];
}

function recording(rows: object[] = []): { q: SdkQueryable; calls: Call[] } {
    const calls: Call[] = [];
    const q: SdkQueryable = {
        async query<T extends object>(sql: string, params: unknown[] = []): Promise<T[]> {
            calls.push({ sql, params });
            return rows as T[];
        },
        async execute(sql: string, params: unknown[] = []) {
            calls.push({ sql, params });
            return { affectedRows: 3, insertId: 0 };
        }
    };
    return { q, calls };
}

const flat = (sql: string) => sql.replace(/\s+/g, ' ').trim();

describe('la purge de rétention', () => {
    it('lit la conservation de chaque appareil, tous espaces confondus', async () => {
        const rows = [
            { id: 'd1', retention_days: null },
            { id: 'd2', retention_days: 7 }
        ];
        const { q, calls } = recording(rows);
        assert.deepEqual(await createRepo(q).devices.listRetentions(), rows);
        assert.deepEqual(calls, [{ sql: 'SELECT id, retention_days FROM devices', params: [] }]);
    });

    it('supprime dans une seule table, bornée à un appareil et à un paquet', async () => {
        const { q, calls } = recording();
        const repo = createRepo(q);
        assert.equal(await repo.metrics.pruneBefore('d1', 1_000, 5_000), 3);
        assert.equal(await repo.processSamples.pruneBefore('d1', 1_000, 5_000), 3);
        assert.equal(await repo.presence.pruneBefore('d1', 1_000, 5_000), 3);
        assert.deepEqual(
            calls.map((call) => flat(call.sql)),
            [
                'DELETE FROM device_metrics WHERE device_id = ? AND pinned = 0 AND ts < ? LIMIT ?',
                'DELETE FROM device_process_samples WHERE device_id = ? AND pinned = 0 AND ts < ? LIMIT ?',
                'DELETE FROM device_presence WHERE device_id = ? AND ts < ? LIMIT ?'
            ]
        );
        for (const call of calls) assert.deepEqual(call.params, ['d1', 1_000, 5_000]);
    });

    it('après un désépinglage, borne en plus la suppression à la plage désépinglée', async () => {
        const { q, calls } = recording();
        const repo = createRepo(q);
        assert.equal(await repo.metrics.deleteExpiredInRange('d1', 10, 20, 1_000, 5_000), 3);
        assert.equal(await repo.processSamples.deleteExpiredInRange('d1', 10, 20, 1_000, 5_000), 3);
        assert.deepEqual(
            calls.map((call) => flat(call.sql)),
            [
                'DELETE FROM device_metrics WHERE device_id = ? AND pinned = 0 AND ts BETWEEN ? AND ? AND ts < ? LIMIT ?',
                'DELETE FROM device_process_samples WHERE device_id = ? AND pinned = 0 AND ts BETWEEN ? AND ? AND ts < ? LIMIT ?'
            ]
        );
        for (const call of calls) assert.deepEqual(call.params, ['d1', 10, 20, 1_000, 5_000]);
    });
});

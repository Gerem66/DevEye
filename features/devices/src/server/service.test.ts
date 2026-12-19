import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { SdkQueryable } from '@deveye/types/sdk/server';
import { createTestServiceDeps } from '@deveye/types/sdk/testing';

import { createRepo, type DeviceRetentionRow, type DevicesRepo } from './repo';

/**
 * Le service du module sur le harnais du SDK : le balayage de rétention (un
 * tick purge les trois tables de chaque appareil à sa conservation, par
 * paquets, sans diffusion ni audit), et la limite de stock `agents`.
 *
 * `MONITORING_RETENTION_DAYS` est posée AVANT le chargement du module, parce
 * que `env.ts` lit l'environnement à l'import : d'où l'import dynamique.
 */

process.env.MONITORING_RETENTION_DAYS = '7';
const { serverEntry } = await import('./index');

const DAY_MS = 86_400_000;

async function unused(): Promise<never> {
    throw new Error('non attendu ici');
}

interface StoredRow {
    device_id: string;
    ts: number;
    pinned?: boolean;
}

interface FakeRepo extends DevicesRepo {
    metricRows: StoredRow[];
    presenceRows: StoredRow[];
    sampleRows: StoredRow[];
    /** Les allègements demandés : `<top>:<âge>h`. */
    thinned: string[];
}

/** Retire en place au plus `limit` lignes non épinglées de l'appareil antérieures à `before`, comme le `DELETE … LIMIT`. */
function pruneFrom(list: StoredRow[], deviceId: string, before: number, limit: number): number {
    let gone = 0;
    for (let i = list.length - 1; i >= 0 && gone < limit; i--) {
        const row = list[i];
        if (row.device_id !== deviceId || row.pinned || row.ts >= before) continue;
        list.splice(i, 1);
        gone++;
    }
    return gone;
}

/** Un dépôt en mémoire pour le balayage : la conservation de chaque appareil, et trois tables qui se purgent. */
function fakeRepo(retentions: DeviceRetentionRow[] = []): FakeRepo {
    const metricRows: StoredRow[] = [];
    const presenceRows: StoredRow[] = [];
    const sampleRows: StoredRow[] = [];
    const thinned: string[] = [];
    const pruneBefore = (list: StoredRow[]) => async (deviceId: string, before: number, limit: number) =>
        pruneFrom(list, deviceId, before, limit);
    return {
        metricRows,
        presenceRows,
        sampleRows,
        thinned,
        devices: {
            findById: unused,
            listVisible: unused,
            findVisible: unused,
            setStatus: unused,
            countActiveInWorkspaces: unused,
            listActiveInWorkspaces: unused,
            listRetentions: async () => retentions.map((r) => ({ ...r })),
            rename: unused,
            setConfig: unused,
            requestDeletion: unused,
            cancelDeletion: unused,
            archive: unused,
            delete: unused,
            reorder: unused
        },
        linkCodes: { create: unused, listActive: unused, revoke: unused },
        metrics: {
            query: unused,
            availableDaySummaries: unused,
            instantTimes: unused,
            setInstantsPinned: unused,
            deleteExpiredInRange: unused,
            pruneBefore: pruneBefore(metricRows)
        },
        presence: { query: unused, onlineAt: unused, pruneBefore: pruneBefore(presenceRows) },
        processSamples: {
            nearest: unused,
            snapshotTimes: unused,
            storage: unused,
            deleteRange: unused,
            deleteExpiredInRange: unused,
            pruneBefore: pruneBefore(sampleRows),
            thinBefore: async (before, keep) => {
                thinned.push(`${keep}:${Math.round((Date.now() - before) / 3_600_000)}h`);
                return 0;
            }
        }
    };
}

/** L'âge en jours des lignes restantes, par appareil. */
function agesLeft(list: StoredRow[], now: number): Record<string, number[]> {
    const left: Record<string, number[]> = {};
    for (const row of list) (left[row.device_id] ??= []).push(Math.round((now - row.ts) / DAY_MS));
    for (const ages of Object.values(left)) ages.sort((a, b) => a - b);
    return left;
}

describe('le balayage de rétention', () => {
    it('est un ticker horaire, et un tick purge chaque appareil à sa conservation, celle de MONITORING_RETENTION_DAYS à défaut', async () => {
        const repo = fakeRepo([
            { id: 'aaaa', retention_days: null },
            { id: 'bbbb', retention_days: 2 },
            { id: 'cccc', retention_days: 30 }
        ]);
        const now = Date.now();
        for (const list of [repo.metricRows, repo.presenceRows, repo.sampleRows]) {
            for (const id of ['aaaa', 'bbbb', 'cccc']) {
                for (const days of [1, 3, 10]) list.push({ device_id: id, ts: now - days * DAY_MS });
            }
        }
        // Un instant épinglé survit à tout âge.
        repo.metricRows.push({ device_id: 'aaaa', ts: now - 20 * DAY_MS, pinned: true });
        repo.sampleRows.push({ device_id: 'aaaa', ts: now - 20 * DAY_MS, pinned: true });
        const deps = createTestServiceDeps<DevicesRepo>({ repo });
        assert.ok(serverEntry.createService, 'le module offre un service');
        serverEntry.createService(deps);

        assert.equal(deps.recorded.tickers.length, 1);
        assert.equal(deps.recorded.tickers[0].intervalMs, 60 * 60 * 1000);
        await deps.recorded.tickers[0].tick();

        // « aaaa » suit les 7 jours de l'environnement, les deux autres leur propre durée.
        assert.deepEqual(agesLeft(repo.presenceRows, now), { aaaa: [1, 3], bbbb: [1], cccc: [1, 3, 10] });
        assert.deepEqual(agesLeft(repo.metricRows, now), { aaaa: [1, 3, 20], bbbb: [1], cccc: [1, 3, 10] });
        assert.deepEqual(agesLeft(repo.sampleRows, now), agesLeft(repo.metricRows, now));
        assert.deepEqual(repo.thinned, ['20:48h']);
        // Une purge ne prévient personne et ne s'audite pas.
        assert.deepEqual(deps.recorded.liveChanges, []);
        assert.deepEqual(deps.recorded.audits, []);
    });

    it('retire par paquets de 5 000, et laisse au passage suivant ce qui dépasse vingt paquets', async () => {
        const repo = fakeRepo([{ id: 'aaaa', retention_days: 1 }]);
        const old = Date.now() - 2 * DAY_MS;
        for (let i = 0; i < 100_001; i++) repo.metricRows.push({ device_id: 'aaaa', ts: old - i });
        const limits: number[] = [];
        const pruneBefore = repo.metrics.pruneBefore;
        repo.metrics.pruneBefore = (deviceId, before, limit) => {
            limits.push(limit);
            return pruneBefore(deviceId, before, limit);
        };
        const deps = createTestServiceDeps<DevicesRepo>({ repo });
        serverEntry.createService!(deps);

        await deps.recorded.tickers[0].tick();
        assert.deepEqual(
            limits,
            Array.from({ length: 20 }, () => 5_000)
        );
        assert.equal(repo.metricRows.length, 1);

        await deps.recorded.tickers[0].tick();
        assert.equal(repo.metricRows.length, 0);
    });

    it('démarre par un passage immédiat, sans attendre la cadence', async () => {
        const repo = fakeRepo([{ id: 'aaaa', retention_days: null }]);
        repo.presenceRows.push({ device_id: 'aaaa', ts: Date.now() - 10 * DAY_MS });
        const deps = createTestServiceDeps<DevicesRepo>({ repo });
        const service = serverEntry.createService!(deps);
        await service.start();
        // Le passage de démarrage n'est pas attendu par `start` : on laisse la
        // boucle d'événements le conclure.
        await new Promise((resolve) => setImmediate(resolve));
        assert.deepEqual(repo.presenceRows, []);
        assert.deepEqual(repo.thinned, ['20:48h']);
        await service.stop();
    });
});

describe('la limite de stock `agents`', () => {
    it('liste ce que compte le compteur, du plus ancien au plus récent', async () => {
        const seen: { sql: string; params: unknown[] }[] = [];
        const q: SdkQueryable = {
            query: <T extends object>(sql: string, params: unknown[] = []) => {
                seen.push({ sql, params });
                const rows = sql.includes('COUNT(*)')
                    ? [{ n: 2 }]
                    : [
                          { id: 'aaaa', workspace_id: 1 },
                          { id: 'bbbb', workspace_id: '2' }
                      ];
                return Promise.resolve(rows as unknown as T[]);
            },
            execute: () => Promise.reject(new Error('aucune écriture attendue'))
        };
        const repo = createRepo(q);
        const listed = await serverEntry.quotas?.agents.list?.(repo, [1, 2]);
        assert.deepEqual(listed, [
            { id: 'aaaa', workspaceId: 1 },
            { id: 'bbbb', workspaceId: 2 }
        ]);
        await repo.devices.countActiveInWorkspaces([1, 2]);

        const [list, count] = seen;
        assert.match(list.sql, /ORDER BY created ASC, id ASC$/);
        // Le même filtre, aux mêmes paramètres : l'hôte met en pause ce qu'il a compté.
        const where = (sql: string) => sql.replace(/ ORDER BY .*$/, '').slice(sql.indexOf('WHERE'));
        assert.equal(where(list.sql), where(count.sql));
        assert.match(where(list.sql), /status = 'active'/);
        assert.deepEqual(list.params, count.params);

        assert.deepEqual(await repo.devices.listActiveInWorkspaces([]), []);
        assert.equal(seen.length, 2);
    });

    it("coupe tout de suite l'agent d'un appareil mis en pause, et laisse la reprise à l'agent", async () => {
        const deps = createTestServiceDeps<DevicesRepo>({ repo: fakeRepo() });
        const service = serverEntry.createService!(deps);
        assert.ok(service.onPlanPause);
        await service.onPlanPause({
            key: 'agents',
            paused: [
                { id: 'aaaa', workspaceId: 1 },
                { id: 'bbbb', workspaceId: 2 }
            ],
            resumed: [{ id: 'cccc', workspaceId: 1 }]
        });
        assert.deepEqual(deps.recorded.agentRequests, [
            { method: 'disconnectAgent', deviceId: 'aaaa' },
            { method: 'disconnectAgent', deviceId: 'bbbb' }
        ]);
    });
});

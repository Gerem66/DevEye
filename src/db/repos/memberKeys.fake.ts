import type { FeatureKeyRow, KeyDepartureRow, MemberKeyRow, MemberKeysRepo, SealedFeatureRow } from './memberKeys';

/** Le dépôt des clés de membres, en mémoire. `usernameOf` : le pseudo d'un compte parti, tant qu'il existe. */
export function memoryMemberKeys(
    now: () => number = () => 1_700_000_000,
    usernameOf: (userId: number) => string | null = () => null
): {
    features: SealedFeatureRow[];
    keys: FeatureKeyRow[];
    copies: MemberKeyRow[];
    departures: KeyDepartureRow[];
    spent: { workspace_id: number; kid: number; feature: string; lost: boolean }[];
    memberKeys: MemberKeysRepo;
} {
    const features: SealedFeatureRow[] = [];
    const keys: FeatureKeyRow[] = [];
    const copies: MemberKeyRow[] = [];
    const departures: KeyDepartureRow[] = [];
    const spent: { workspace_id: number; kid: number; feature: string; lost: boolean }[] = [];
    let ids = 0;
    const pending = (workspaceId: number, feature: string) => (d: KeyDepartureRow) =>
        d.workspace_id === workspaceId && d.feature === feature && d.renewed_at === null;
    const memberKeys: MemberKeysRepo = {
        sealedFeatures: async (workspaceId) =>
            features
                .filter((f) => f.workspace_id === workspaceId)
                .sort((a, b) => a.feature.localeCompare(b.feature))
                .map((f) => ({ ...f })),
        async seal(workspaceId, feature, byUserId) {
            if (features.some((f) => f.workspace_id === workspaceId && f.feature === feature)) return false;
            features.push({
                workspace_id: workspaceId,
                feature,
                enabled_by: byUserId,
                enabled_at: now(),
                unsealing_at: null
            });
            return true;
        },
        keys: async (workspaceId) => keys.filter((k) => k.workspace_id === workspaceId).sort((a, b) => a.kid - b.kid),
        async insertKey(workspaceId, feature, kid) {
            if (keys.some((k) => k.workspace_id === workspaceId && k.kid === kid)) return null;
            const id = ++ids;
            keys.push({ id, workspace_id: workspaceId, feature, kid, state: 'current' });
            return id;
        },
        async retireOthers(workspaceId, feature, keyId) {
            for (const key of keys) {
                if (key.workspace_id === workspaceId && key.feature === feature && key.id !== keyId) {
                    key.state = 'retiring';
                }
            }
        },
        async dropRetired(workspaceId, keyIds) {
            for (let i = keys.length - 1; i >= 0; i -= 1) {
                const key = keys[i];
                if (key.workspace_id !== workspaceId || key.state !== 'retiring' || !keyIds.includes(key.id)) continue;
                keys.splice(i, 1);
                for (let j = copies.length - 1; j >= 0; j -= 1) {
                    if (copies[j].key_id === key.id) copies.splice(j, 1);
                }
            }
        },
        copies: async (workspaceId) =>
            copies
                .filter((c) => c.workspace_id === workspaceId)
                .sort((a, b) => a.key_id - b.key_id || a.user_id - b.user_id),
        async insertCopy(copy) {
            if (copies.some((c) => c.key_id === copy.key_id && c.user_id === copy.user_id)) return false;
            copies.push({ ...copy });
            return true;
        },
        async removeCopies(workspaceId, keyIds, userIds) {
            for (let i = copies.length - 1; i >= 0; i -= 1) {
                const copy = copies[i];
                if (copy.workspace_id !== workspaceId) continue;
                if (keyIds.includes(copy.key_id) && userIds.includes(copy.user_id)) copies.splice(i, 1);
            }
        },
        workspacesHeldBy: async (userId) =>
            [...new Set(copies.filter((c) => c.user_id === userId).map((c) => c.workspace_id))].sort((a, b) => a - b),
        async removeCopiesOfUser(userId) {
            for (let i = copies.length - 1; i >= 0; i -= 1) {
                if (copies[i].user_id === userId) copies.splice(i, 1);
            }
        },
        departures: async (workspaceId) =>
            departures
                .filter((d) => d.workspace_id === workspaceId)
                .sort((a, b) => a.left_at - b.left_at || a.id - b.id)
                .map((d) => ({ ...d, username: d.user_id === null ? null : usernameOf(d.user_id) })),
        async addDeparture(workspaceId, feature, userId, at) {
            departures.push({
                id: ++ids,
                workspace_id: workspaceId,
                feature,
                user_id: userId,
                username: null,
                left_at: at,
                renewed_at: null
            });
        },
        async dropDepartures(workspaceId, feature, userIds) {
            const mine = pending(workspaceId, feature);
            for (let i = departures.length - 1; i >= 0; i -= 1) {
                const d = departures[i];
                if (mine(d) && d.user_id !== null && userIds.includes(d.user_id)) departures.splice(i, 1);
            }
        },
        async markRenewed(workspaceId, feature, at) {
            for (let i = departures.length - 1; i >= 0; i -= 1) {
                const d = departures[i];
                if (d.workspace_id !== workspaceId || d.feature !== feature) continue;
                if (d.renewed_at === null) d.renewed_at = at;
                else departures.splice(i, 1);
            }
        },
        async beginUnsealing(workspaceId, feature, at) {
            const row = features.find((f) => f.workspace_id === workspaceId && f.feature === feature);
            if (!row || row.unsealing_at !== null) return false;
            row.unsealing_at = at;
            for (const key of keys) {
                if (key.workspace_id === workspaceId && key.feature === feature) key.state = 'retiring';
            }
            return true;
        },
        async unseal(workspaceId, feature, lost) {
            const own = (row: { workspace_id: number; feature: string }): boolean =>
                row.workspace_id === workspaceId && row.feature === feature;
            for (let i = keys.length - 1; i >= 0; i -= 1) {
                const key = keys[i];
                if (!own(key)) continue;
                if (!spent.some((s) => s.workspace_id === workspaceId && s.kid === key.kid)) {
                    spent.push({ workspace_id: workspaceId, kid: key.kid, feature, lost });
                }
                for (let j = copies.length - 1; j >= 0; j -= 1) {
                    if (copies[j].key_id === key.id) copies.splice(j, 1);
                }
                keys.splice(i, 1);
            }
            for (let i = departures.length - 1; i >= 0; i -= 1) {
                if (own(departures[i])) departures.splice(i, 1);
            }
            for (let i = features.length - 1; i >= 0; i -= 1) {
                if (own(features[i])) features.splice(i, 1);
            }
        },
        spentKids: async (workspaceId) =>
            spent
                .filter((s) => s.workspace_id === workspaceId)
                .sort((a, b) => a.kid - b.kid)
                .map((s) => ({ kid: s.kid, lost: s.lost }))
    };
    return { features, keys, copies, departures, spent, memberKeys };
}

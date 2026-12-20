import type { FeatureKeyRow, MemberKeyRow, MemberKeysRepo, SealedFeatureRow } from './memberKeys';

/** Le dépôt des clés de membres, en mémoire. */
export function memoryMemberKeys(now: () => number = () => 1_700_000_000): {
    features: SealedFeatureRow[];
    keys: FeatureKeyRow[];
    copies: MemberKeyRow[];
    memberKeys: MemberKeysRepo;
} {
    const features: SealedFeatureRow[] = [];
    const keys: FeatureKeyRow[] = [];
    const copies: MemberKeyRow[] = [];
    let ids = 0;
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
                renewal_due: null
            });
            return true;
        },
        async markRenewalDue(workspaceId, feature, at) {
            const row = features.find((f) => f.workspace_id === workspaceId && f.feature === feature);
            if (row && row.renewal_due === null) row.renewal_due = at;
        },
        keys: async (workspaceId) => keys.filter((k) => k.workspace_id === workspaceId).sort((a, b) => a.kid - b.kid),
        async insertKey(workspaceId, feature, kid) {
            if (keys.some((k) => k.workspace_id === workspaceId && k.kid === kid)) return null;
            const id = ++ids;
            keys.push({ id, workspace_id: workspaceId, feature, kid, state: 'current' });
            return id;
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
        }
    };
    return { features, keys, copies, memberKeys };
}

import type { UserIdentityKeyRow, UserIdentityKeysRepo } from './identityKeys';

/** Le dépôt des paires de clés, en mémoire. `members` dit qui est membre de quel espace. */
export function memoryIdentityKeys(members: ReadonlyMap<number, readonly number[]> = new Map()): {
    rows: UserIdentityKeyRow[];
    userIdentityKeys: UserIdentityKeysRepo;
} {
    const rows: UserIdentityKeyRow[] = [];
    const pins = new Map<number, { sealed: string; revision: number }>();
    const mine = (userId: number): UserIdentityKeyRow | undefined => rows.find((r) => r.user_id === userId);
    const userIdentityKeys: UserIdentityKeysRepo = {
        get: async (userId) => mine(userId) ?? null,
        async insert(userId, publicKey, wrapped, recoveryWrapped) {
            if (mine(userId)) return false;
            rows.push({ user_id: userId, public_key: publicKey, wrapped, recovery_wrapped: recoveryWrapped });
            return true;
        },
        async setWrapped(userId, wrapped) {
            const row = mine(userId);
            if (row) row.wrapped = wrapped;
        },
        async setRecoveryCopy(userId, recoveryWrapped) {
            const row = mine(userId);
            if (row) row.recovery_wrapped = recoveryWrapped;
        },
        async remove(userId) {
            const at = rows.findIndex((r) => r.user_id === userId);
            if (at >= 0) rows.splice(at, 1);
            pins.delete(userId);
        },
        publicKeysOfMembers: async (workspaceId) =>
            rows
                .filter((r) => members.get(workspaceId)?.includes(r.user_id))
                .map((r) => ({ user_id: r.user_id, public_key: r.public_key }))
                .sort((a, b) => a.user_id - b.user_id),
        pins: async (userId) => pins.get(userId) ?? null,
        async setPins(userId, sealed, revision) {
            if ((pins.get(userId)?.revision ?? 0) !== revision) return null;
            pins.set(userId, { sealed, revision: revision + 1 });
            return revision + 1;
        }
    };
    return { rows, userIdentityKeys };
}

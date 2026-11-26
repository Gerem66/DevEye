import type {
    UserClientKeyRow,
    UserClientKeysRepo,
    WorkspaceClientKeyRow,
    WorkspaceClientKeysRepo
} from './clientKeys';

/** Les deux dépôts des clés du navigateur, en mémoire, pour les tests des services qui les écrivent. */
export function memoryClientKeys(): {
    users: UserClientKeyRow[];
    workspaces: WorkspaceClientKeyRow[];
    userClientKeys: UserClientKeysRepo;
    workspaceClientKeys: WorkspaceClientKeysRepo;
} {
    const users: UserClientKeyRow[] = [];
    const workspaces: WorkspaceClientKeyRow[] = [];
    let ids = 0;
    const mine = (userId: number, kid: number): UserClientKeyRow | undefined =>
        users.find((r) => r.user_id === userId && r.kid === kid);

    const userClientKeys: UserClientKeysRepo = {
        list: async (userId) => users.filter((r) => r.user_id === userId).sort((a, b) => a.kid - b.kid),
        async insertWrapped(userId, kid, wrapped, recoveryWrapped) {
            if (mine(userId, kid)) return false;
            users.push({
                id: ++ids,
                user_id: userId,
                kid,
                state: 'current',
                wrapped,
                recovery_wrapped: recoveryWrapped,
                escrow: null
            });
            return true;
        },
        async insertHeld(userId, kid, seal) {
            if (mine(userId, kid)) return false;
            const id = ++ids;
            users.push({
                id,
                user_id: userId,
                kid,
                state: 'current',
                wrapped: null,
                recovery_wrapped: null,
                escrow: seal(id)
            });
            return true;
        },
        async retireOthers(userId, kid) {
            for (const row of users) {
                if (row.user_id === userId && row.kid !== kid && row.state !== 'lost') row.state = 'retiring';
            }
        },
        async setWrapped(userId, kid, wrapped) {
            const row = mine(userId, kid);
            if (row) row.wrapped = wrapped;
        },
        async setRecoveryCopy(userId, kid, recoveryWrapped) {
            const row = mine(userId, kid);
            if (row) row.recovery_wrapped = recoveryWrapped;
        },
        async hold(userId, kid, escrow) {
            const row = mine(userId, kid);
            if (row) Object.assign(row, { escrow, wrapped: null, recovery_wrapped: null });
        },
        async lose(userId, kid) {
            const row = mine(userId, kid);
            if (row) Object.assign(row, { state: 'lost', wrapped: null, recovery_wrapped: null, escrow: null });
        },
        async remove(userId, kid) {
            const at = users.findIndex((r) => r.user_id === userId && r.kid === kid);
            if (at >= 0) users.splice(at, 1);
        }
    };

    const workspaceClientKeys: WorkspaceClientKeysRepo = {
        list: async (workspaceId) =>
            workspaces.filter((r) => r.workspace_id === workspaceId).sort((a, b) => a.kid - b.kid),
        async insertHeld(workspaceId, kid, seal) {
            if (workspaces.some((r) => r.workspace_id === workspaceId && r.kid === kid)) return false;
            const id = ++ids;
            workspaces.push({ id, workspace_id: workspaceId, kid, state: 'current', escrow: seal(id) });
            return true;
        }
    };

    return { users, workspaces, userClientKeys, workspaceClientKeys };
}

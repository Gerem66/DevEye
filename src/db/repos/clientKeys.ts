import type { Queryable } from '../pool';

type Q = Queryable;

export type ClientKeyState = 'current' | 'retiring';

/** Une ligne porte `wrapped` (illisible ici) ou `escrow` (scellée par la clé serveur), jamais les deux. */
export interface UserClientKeyRow {
    id: number;
    user_id: number;
    kid: number;
    state: ClientKeyState;
    wrapped: string | null;
    recovery_wrapped: string | null;
    escrow: string | null;
}

export interface WorkspaceClientKeyRow {
    id: number;
    workspace_id: number;
    kid: number;
    state: ClientKeyState;
    escrow: string | null;
}

const USER_COLUMNS = 'id, user_id, kid, state, wrapped, recovery_wrapped, escrow';

export interface UserClientKeysRepo {
    /** Les clés du compte, de la plus ancienne à la plus récente. */
    list(userId: number): Promise<UserClientKeyRow[]>;
    /** Une clé emballée par l'appareil. Faux quand ce `kid` est déjà pris. */
    insertWrapped(userId: number, kid: number, wrapped: string, recoveryWrapped: string | null): Promise<boolean>;
    /** Une clé que le serveur garde : `seal` reçoit l'identifiant de la ligne, auquel le sceau se lie. Faux quand ce `kid` est déjà pris. */
    insertHeld(userId: number, kid: number, seal: (rowId: number) => string): Promise<boolean>;
    /** Toutes les clés du compte sauf celle-ci passent en retrait. */
    retireOthers(userId: number, kid: number): Promise<void>;
    setWrapped(userId: number, kid: number, wrapped: string): Promise<void>;
    setRecoveryCopy(userId: number, kid: number, recoveryWrapped: string | null): Promise<void>;
    /** La clé passe sous la garde du serveur : ses emballages s'effacent. */
    hold(userId: number, kid: number, escrow: string): Promise<void>;
    remove(userId: number, kid: number): Promise<void>;
}

export function userClientKeysRepo(pool: Q): UserClientKeysRepo {
    return {
        async list(userId) {
            const r = await pool.query<UserClientKeyRow>(
                `SELECT ${USER_COLUMNS} FROM user_client_keys WHERE user_id = ? ORDER BY kid`,
                [userId]
            );
            return r.rows;
        },
        async insertWrapped(userId, kid, wrapped, recoveryWrapped) {
            const r = await pool.query(
                'INSERT IGNORE INTO user_client_keys (user_id, kid, wrapped, recovery_wrapped) VALUES (?, ?, ?, ?)',
                [userId, kid, wrapped, recoveryWrapped]
            );
            return r.rowCount === 1;
        },
        async insertHeld(userId, kid, seal) {
            const r = await pool.query('INSERT IGNORE INTO user_client_keys (user_id, kid) VALUES (?, ?)', [
                userId,
                kid
            ]);
            if (r.rowCount !== 1) return false;
            await pool.query('UPDATE user_client_keys SET escrow = ? WHERE id = ? AND user_id = ?', [
                seal(r.insertId),
                r.insertId,
                userId
            ]);
            return true;
        },
        async retireOthers(userId, kid) {
            await pool.query("UPDATE user_client_keys SET state = 'retiring' WHERE user_id = ? AND kid <> ?", [
                userId,
                kid
            ]);
        },
        async setWrapped(userId, kid, wrapped) {
            await pool.query('UPDATE user_client_keys SET wrapped = ? WHERE user_id = ? AND kid = ?', [
                wrapped,
                userId,
                kid
            ]);
        },
        async setRecoveryCopy(userId, kid, recoveryWrapped) {
            await pool.query('UPDATE user_client_keys SET recovery_wrapped = ? WHERE user_id = ? AND kid = ?', [
                recoveryWrapped,
                userId,
                kid
            ]);
        },
        async hold(userId, kid, escrow) {
            await pool.query(
                `UPDATE user_client_keys SET escrow = ?, wrapped = NULL, recovery_wrapped = NULL
                  WHERE user_id = ? AND kid = ?`,
                [escrow, userId, kid]
            );
        },
        async remove(userId, kid) {
            await pool.query('DELETE FROM user_client_keys WHERE user_id = ? AND kid = ?', [userId, kid]);
        }
    };
}

export interface WorkspaceClientKeysRepo {
    list(workspaceId: number): Promise<WorkspaceClientKeyRow[]>;
    /** Comme {@link UserClientKeysRepo.insertHeld}. */
    insertHeld(workspaceId: number, kid: number, seal: (rowId: number) => string): Promise<boolean>;
}

export function workspaceClientKeysRepo(pool: Q): WorkspaceClientKeysRepo {
    return {
        async list(workspaceId) {
            const r = await pool.query<WorkspaceClientKeyRow>(
                'SELECT id, workspace_id, kid, state, escrow FROM workspace_client_keys WHERE workspace_id = ? ORDER BY kid',
                [workspaceId]
            );
            return r.rows;
        },
        async insertHeld(workspaceId, kid, seal) {
            const r = await pool.query('INSERT IGNORE INTO workspace_client_keys (workspace_id, kid) VALUES (?, ?)', [
                workspaceId,
                kid
            ]);
            if (r.rowCount !== 1) return false;
            await pool.query('UPDATE workspace_client_keys SET escrow = ? WHERE id = ? AND workspace_id = ?', [
                seal(r.insertId),
                r.insertId,
                workspaceId
            ]);
            return true;
        }
    };
}

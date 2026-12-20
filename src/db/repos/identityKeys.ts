import type { Queryable } from '../pool';

/** La paire de clés d'un compte : `wrapped` et `recovery_wrapped` sont illisibles ici. */
export interface UserIdentityKeyRow {
    user_id: number;
    public_key: string;
    wrapped: string;
    recovery_wrapped: string | null;
}

export interface UserIdentityKeysRepo {
    get(userId: number): Promise<UserIdentityKeyRow | null>;
    /** Faux quand le compte en a déjà une. */
    insert(userId: number, publicKey: string, wrapped: string, recoveryWrapped: string | null): Promise<boolean>;
    setWrapped(userId: number, wrapped: string): Promise<void>;
    setRecoveryCopy(userId: number, recoveryWrapped: string | null): Promise<void>;
    remove(userId: number): Promise<void>;
    /** Les clés publiques des membres d'un espace qui en ont une. */
    publicKeysOfMembers(workspaceId: number): Promise<{ user_id: number; public_key: string }[]>;
}

export function userIdentityKeysRepo(pool: Queryable): UserIdentityKeysRepo {
    return {
        async get(userId) {
            const r = await pool.query<UserIdentityKeyRow>(
                'SELECT user_id, public_key, wrapped, recovery_wrapped FROM user_identity_keys WHERE user_id = ?',
                [userId]
            );
            return r.rows[0] ?? null;
        },
        async insert(userId, publicKey, wrapped, recoveryWrapped) {
            const r = await pool.query(
                `INSERT IGNORE INTO user_identity_keys (user_id, public_key, wrapped, recovery_wrapped)
                 VALUES (?, ?, ?, ?)`,
                [userId, publicKey, wrapped, recoveryWrapped]
            );
            return r.rowCount === 1;
        },
        async setWrapped(userId, wrapped) {
            await pool.query('UPDATE user_identity_keys SET wrapped = ? WHERE user_id = ?', [wrapped, userId]);
        },
        async setRecoveryCopy(userId, recoveryWrapped) {
            await pool.query('UPDATE user_identity_keys SET recovery_wrapped = ? WHERE user_id = ?', [
                recoveryWrapped,
                userId
            ]);
        },
        async remove(userId) {
            await pool.query('DELETE FROM user_identity_keys WHERE user_id = ?', [userId]);
        },
        async publicKeysOfMembers(workspaceId) {
            const r = await pool.query<{ user_id: number; public_key: string }>(
                `SELECT k.user_id, k.public_key
                   FROM workspace_members m
                   JOIN user_identity_keys k ON k.user_id = m.user_id
                  WHERE m.workspace_id = ?
                  ORDER BY k.user_id`,
                [workspaceId]
            );
            return r.rows;
        }
    };
}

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
    /** Ce que le compte retient des clés des autres, illisible ici ; `null` tant qu'aucun appareil ne l'a posé. */
    pins(userId: number): Promise<{ sealed: string; revision: number } | null>;
    /**
     * Pose la liste si `revision` est encore celle que l'appareil a lue (0 :
     * aucune). Rend la révision nouvelle, `null` quand un autre a écrit depuis.
     */
    setPins(userId: number, sealed: string, revision: number): Promise<number | null>;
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
        },
        async pins(userId) {
            const r = await pool.query<{ sealed: string; revision: number }>(
                'SELECT sealed, revision FROM user_identity_pins WHERE user_id = ?',
                [userId]
            );
            return r.rows[0] ?? null;
        },
        async setPins(userId, sealed, revision) {
            const r =
                revision === 0
                    ? await pool.query(
                          'INSERT IGNORE INTO user_identity_pins (user_id, sealed, revision) VALUES (?, ?, 1)',
                          [userId, sealed]
                      )
                    : await pool.query(
                          'UPDATE user_identity_pins SET sealed = ?, revision = revision + 1 WHERE user_id = ? AND revision = ?',
                          [sealed, userId, revision]
                      );
            return r.rowCount === 1 ? revision + 1 : null;
        }
    };
}

import type { Queryable } from '../pool';
import type { ClientKeyState } from './clientKeys';

/** Une fonctionnalité d'un espace partagé passée de bout en bout. */
export interface SealedFeatureRow {
    workspace_id: number;
    feature: string;
    enabled_by: number | null;
    enabled_at: number;
    /** Depuis quand la clé est à renouveler ; `null` tant que tous ceux qui l'ont tenue ont encore le droit. */
    renewal_due: number | null;
}

/** Une génération de la clé d'une fonctionnalité scellée. */
export interface FeatureKeyRow {
    id: number;
    workspace_id: number;
    feature: string;
    kid: number;
    state: ClientKeyState;
}

/** L'exemplaire d'un membre : `sealed` est illisible ici. */
export interface MemberKeyRow {
    key_id: number;
    workspace_id: number;
    user_id: number;
    sealed: string;
    sender_key: string;
    sealed_by: number | null;
}

export interface MemberKeysRepo {
    sealedFeatures(workspaceId: number): Promise<SealedFeatureRow[]>;
    /** Faux quand la fonctionnalité est déjà scellée dans cet espace. */
    seal(workspaceId: number, feature: string, byUserId: number): Promise<boolean>;
    /** Sans effet sur une clé déjà à renouveler : la date reste celle du premier départ. */
    markRenewalDue(workspaceId: number, feature: string, at: number): Promise<void>;
    /** Les clés des fonctionnalités scellées d'un espace, de la plus ancienne à la plus récente. */
    keys(workspaceId: number): Promise<FeatureKeyRow[]>;
    /** L'identifiant de la clé posée ; `null` quand ce rang est déjà pris dans l'espace. */
    insertKey(workspaceId: number, feature: string, kid: number, byUserId: number): Promise<number | null>;
    copies(workspaceId: number): Promise<MemberKeyRow[]>;
    /** Faux quand ce membre a déjà son exemplaire de cette clé. */
    insertCopy(copy: Omit<MemberKeyRow, 'sealed_by'> & { sealed_by: number }): Promise<boolean>;
    /** Retire les exemplaires que ces comptes tiennent de ces clés. */
    removeCopies(workspaceId: number, keyIds: readonly number[], userIds: readonly number[]): Promise<void>;
    /** Les espaces où ce compte tient un exemplaire. */
    workspacesHeldBy(userId: number): Promise<number[]>;
    /** Tous les exemplaires d'un compte, où qu'ils soient : sa paire de clés ne les ouvre plus. */
    removeCopiesOfUser(userId: number): Promise<void>;
}

export function memberKeysRepo(pool: Queryable): MemberKeysRepo {
    return {
        async sealedFeatures(workspaceId) {
            const r = await pool.query<SealedFeatureRow>(
                `SELECT workspace_id, feature, enabled_by, enabled_at, renewal_due
                   FROM workspace_sealed_features WHERE workspace_id = ? ORDER BY feature`,
                [workspaceId]
            );
            return r.rows.map((row) => ({
                ...row,
                enabled_at: Number(row.enabled_at),
                renewal_due: row.renewal_due === null ? null : Number(row.renewal_due)
            }));
        },
        async seal(workspaceId, feature, byUserId) {
            const r = await pool.query(
                'INSERT IGNORE INTO workspace_sealed_features (workspace_id, feature, enabled_by) VALUES (?, ?, ?)',
                [workspaceId, feature, byUserId]
            );
            return r.rowCount === 1;
        },
        async markRenewalDue(workspaceId, feature, at) {
            await pool.query(
                `UPDATE workspace_sealed_features SET renewal_due = ?
                  WHERE workspace_id = ? AND feature = ? AND renewal_due IS NULL`,
                [at, workspaceId, feature]
            );
        },
        async keys(workspaceId) {
            const r = await pool.query<FeatureKeyRow>(
                'SELECT id, workspace_id, feature, kid, state FROM workspace_feature_keys WHERE workspace_id = ? ORDER BY kid',
                [workspaceId]
            );
            return r.rows.map((row) => ({ ...row, id: Number(row.id) }));
        },
        async insertKey(workspaceId, feature, kid, byUserId) {
            const r = await pool.query(
                'INSERT IGNORE INTO workspace_feature_keys (workspace_id, feature, kid, created_by) VALUES (?, ?, ?, ?)',
                [workspaceId, feature, kid, byUserId]
            );
            return r.rowCount === 1 ? r.insertId : null;
        },
        async copies(workspaceId) {
            const r = await pool.query<MemberKeyRow>(
                `SELECT key_id, workspace_id, user_id, sealed, sender_key, sealed_by
                   FROM workspace_member_keys WHERE workspace_id = ? ORDER BY key_id, user_id`,
                [workspaceId]
            );
            return r.rows.map((row) => ({ ...row, key_id: Number(row.key_id) }));
        },
        async insertCopy(copy) {
            const r = await pool.query(
                `INSERT IGNORE INTO workspace_member_keys (key_id, workspace_id, user_id, sealed, sender_key, sealed_by)
                 VALUES (?, ?, ?, ?, ?, ?)`,
                [copy.key_id, copy.workspace_id, copy.user_id, copy.sealed, copy.sender_key, copy.sealed_by]
            );
            return r.rowCount === 1;
        },
        async removeCopies(workspaceId, keyIds, userIds) {
            if (keyIds.length === 0 || userIds.length === 0) return;
            await pool.query(
                'DELETE FROM workspace_member_keys WHERE workspace_id = ? AND key_id IN (?) AND user_id IN (?)',
                [workspaceId, keyIds, userIds]
            );
        },
        async workspacesHeldBy(userId) {
            const r = await pool.query<{ workspace_id: number }>(
                'SELECT DISTINCT workspace_id FROM workspace_member_keys WHERE user_id = ? ORDER BY workspace_id',
                [userId]
            );
            return r.rows.map((row) => row.workspace_id);
        },
        async removeCopiesOfUser(userId) {
            await pool.query('DELETE FROM workspace_member_keys WHERE user_id = ?', [userId]);
        }
    };
}

import type { Queryable } from '../pool';
import type { ClientKeyState } from './clientKeys';

/** Une fonctionnalité d'un espace partagé passée de bout en bout. */
export interface SealedFeatureRow {
    workspace_id: number;
    feature: string;
    enabled_by: number | null;
    enabled_at: number;
    /** Depuis quand elle repasse sous la clé de l'espace ; `null` sinon. */
    unsealing_at: number | null;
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

/**
 * Un membre qui a tenu la clé courante d'une fonctionnalité et n'a plus le
 * droit de l'ouvrir. Sans `renewed_at`, la clé est à renouveler après lui.
 */
export interface KeyDepartureRow {
    id: number;
    workspace_id: number;
    feature: string;
    /** `null` une fois le compte supprimé. */
    user_id: number | null;
    username: string | null;
    left_at: number;
    renewed_at: number | null;
}

export interface MemberKeysRepo {
    sealedFeatures(workspaceId: number): Promise<SealedFeatureRow[]>;
    /** Faux quand la fonctionnalité est déjà scellée dans cet espace. */
    seal(workspaceId: number, feature: string, byUserId: number): Promise<boolean>;
    /** Les clés des fonctionnalités scellées d'un espace, de la plus ancienne à la plus récente. */
    keys(workspaceId: number): Promise<FeatureKeyRow[]>;
    /** L'identifiant de la clé posée ; `null` quand ce rang est déjà pris dans l'espace. */
    insertKey(workspaceId: number, feature: string, kid: number, byUserId: number): Promise<number | null>;
    /** Cette clé devient la seule courante de sa fonctionnalité : les autres passent en retrait. */
    retireOthers(workspaceId: number, feature: string, keyId: number): Promise<void>;
    /** Retire des clés en retrait, et leurs exemplaires avec elles. */
    dropRetired(workspaceId: number, keyIds: readonly number[]): Promise<void>;
    copies(workspaceId: number): Promise<MemberKeyRow[]>;
    /** Faux quand ce membre a déjà son exemplaire de cette clé. */
    insertCopy(copy: Omit<MemberKeyRow, 'sealed_by'> & { sealed_by: number }): Promise<boolean>;
    /** Retire les exemplaires que ces comptes tiennent de ces clés. */
    removeCopies(workspaceId: number, keyIds: readonly number[], userIds: readonly number[]): Promise<void>;
    /** Les espaces où ce compte tient un exemplaire. */
    workspacesHeldBy(userId: number): Promise<number[]>;
    /** Tous les exemplaires d'un compte, où qu'ils soient : sa paire de clés ne les ouvre plus. */
    removeCopiesOfUser(userId: number): Promise<void>;
    /** Les départs notés dans un espace, du plus ancien au plus récent. */
    departures(workspaceId: number): Promise<KeyDepartureRow[]>;
    addDeparture(workspaceId: number, feature: string, userId: number, at: number): Promise<void>;
    /** Ces comptes ont de nouveau le droit d'ouvrir la fonctionnalité : leur départ en attente ne compte plus. */
    dropDepartures(workspaceId: number, feature: string, userIds: readonly number[]): Promise<void>;
    /** La clé vient d'être renouvelée : les départs en attente sont datés, ceux du renouvellement d'avant oubliés. */
    markRenewed(workspaceId: number, feature: string, at: number): Promise<void>;
    /**
     * La fonctionnalité repasse sous la clé de l'espace : plus aucune de ses
     * clés n'est courante. Faux quand c'était déjà en cours.
     */
    beginUnsealing(workspaceId: number, feature: string, at: number): Promise<boolean>;
    /**
     * La fonctionnalité n'est plus scellée : ses clés, leurs exemplaires et ses
     * départs partent, et leurs rangs sont notés pour ne pas resservir. `lost` :
     * ce qu'elles scellaient encore ne s'ouvrira plus.
     */
    unseal(workspaceId: number, feature: string, lost: boolean): Promise<void>;
    /** Les rangs qui ne se redonnent pas dans cet espace. */
    spentKids(workspaceId: number): Promise<{ kid: number; lost: boolean }[]>;
}

export function memberKeysRepo(pool: Queryable): MemberKeysRepo {
    return {
        async sealedFeatures(workspaceId) {
            const r = await pool.query<SealedFeatureRow>(
                `SELECT workspace_id, feature, enabled_by, enabled_at, unsealing_at
                   FROM workspace_sealed_features WHERE workspace_id = ? ORDER BY feature`,
                [workspaceId]
            );
            return r.rows.map((row) => ({
                ...row,
                enabled_at: Number(row.enabled_at),
                unsealing_at: row.unsealing_at === null ? null : Number(row.unsealing_at)
            }));
        },
        async seal(workspaceId, feature, byUserId) {
            const r = await pool.query(
                'INSERT IGNORE INTO workspace_sealed_features (workspace_id, feature, enabled_by) VALUES (?, ?, ?)',
                [workspaceId, feature, byUserId]
            );
            return r.rowCount === 1;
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
        async retireOthers(workspaceId, feature, keyId) {
            await pool.query(
                `UPDATE workspace_feature_keys SET state = 'retiring'
                  WHERE workspace_id = ? AND feature = ? AND id <> ? AND state = 'current'`,
                [workspaceId, feature, keyId]
            );
        },
        async dropRetired(workspaceId, keyIds) {
            if (keyIds.length === 0) return;
            await pool.query(
                `DELETE FROM workspace_feature_keys WHERE workspace_id = ? AND id IN (?) AND state = 'retiring'`,
                [workspaceId, keyIds]
            );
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
        },
        async departures(workspaceId) {
            const r = await pool.query<KeyDepartureRow>(
                `SELECT d.id, d.workspace_id, d.feature, d.user_id, u.username, d.left_at, d.renewed_at
                   FROM workspace_key_departures d
                   LEFT JOIN users u ON u.id = d.user_id
                  WHERE d.workspace_id = ? ORDER BY d.left_at, d.id`,
                [workspaceId]
            );
            return r.rows.map((row) => ({
                ...row,
                id: Number(row.id),
                left_at: Number(row.left_at),
                renewed_at: row.renewed_at === null ? null : Number(row.renewed_at)
            }));
        },
        async addDeparture(workspaceId, feature, userId, at) {
            await pool.query(
                'INSERT INTO workspace_key_departures (workspace_id, feature, user_id, left_at) VALUES (?, ?, ?, ?)',
                [workspaceId, feature, userId, at]
            );
        },
        async dropDepartures(workspaceId, feature, userIds) {
            if (userIds.length === 0) return;
            await pool.query(
                `DELETE FROM workspace_key_departures
                  WHERE workspace_id = ? AND feature = ? AND renewed_at IS NULL AND user_id IN (?)`,
                [workspaceId, feature, userIds]
            );
        },
        async markRenewed(workspaceId, feature, at) {
            await pool.query(
                'DELETE FROM workspace_key_departures WHERE workspace_id = ? AND feature = ? AND renewed_at IS NOT NULL',
                [workspaceId, feature]
            );
            await pool.query(
                'UPDATE workspace_key_departures SET renewed_at = ? WHERE workspace_id = ? AND feature = ? AND renewed_at IS NULL',
                [at, workspaceId, feature]
            );
        },
        async beginUnsealing(workspaceId, feature, at) {
            const r = await pool.query(
                `UPDATE workspace_sealed_features SET unsealing_at = ?
                  WHERE workspace_id = ? AND feature = ? AND unsealing_at IS NULL`,
                [at, workspaceId, feature]
            );
            if (r.rowCount !== 1) return false;
            await pool.query(
                `UPDATE workspace_feature_keys SET state = 'retiring'
                  WHERE workspace_id = ? AND feature = ? AND state = 'current'`,
                [workspaceId, feature]
            );
            return true;
        },
        async unseal(workspaceId, feature, lost) {
            const spent = await pool.query<{ kid: number }>(
                'SELECT kid FROM workspace_feature_keys WHERE workspace_id = ? AND feature = ?',
                [workspaceId, feature]
            );
            for (const { kid } of spent.rows) {
                await pool.query(
                    'INSERT IGNORE INTO workspace_spent_keys (workspace_id, kid, feature, lost) VALUES (?, ?, ?, ?)',
                    [workspaceId, kid, feature, lost ? 1 : 0]
                );
            }
            await pool.query('DELETE FROM workspace_sealed_features WHERE workspace_id = ? AND feature = ?', [
                workspaceId,
                feature
            ]);
        },
        async spentKids(workspaceId) {
            const r = await pool.query<{ kid: number; lost: number }>(
                'SELECT kid, lost FROM workspace_spent_keys WHERE workspace_id = ? ORDER BY kid',
                [workspaceId]
            );
            return r.rows.map((row) => ({ kid: row.kid, lost: Number(row.lost) === 1 }));
        }
    };
}

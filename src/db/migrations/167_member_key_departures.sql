-- Qui a perdu le droit d'ouvrir une fonctionnalité scellée de bout en bout
-- après en avoir tenu la clé courante : tant qu'une ligne n'a pas de
-- `renewed_at`, la clé est à renouveler. Le renouvellement date les lignes
-- qu'il couvre, et seules celles du dernier sont gardées.
CREATE TABLE IF NOT EXISTS workspace_key_departures (
    id           BIGINT      NOT NULL AUTO_INCREMENT PRIMARY KEY,
    workspace_id INT         NOT NULL,
    feature      VARCHAR(64) NOT NULL,
    user_id      INT         NULL,
    left_at      BIGINT      NOT NULL,
    renewed_at   BIGINT      NULL,
    KEY idx_workspace_key_departures_feature (workspace_id, feature),
    CONSTRAINT fk_workspace_key_departures_feature FOREIGN KEY (workspace_id, feature) REFERENCES workspace_sealed_features(workspace_id, feature) ON DELETE CASCADE,
    CONSTRAINT fk_workspace_key_departures_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- La date seule que portait la fonctionnalité devient une ligne sans nom, puis
-- la colonne part. Conditionnel via INFORMATION_SCHEMA + SQL dynamique, jamais
-- `DROP COLUMN IF EXISTS` (extension MariaDB, refusée par MySQL).
SET @sealed_renewal_due_exists = (
    SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'workspace_sealed_features' AND COLUMN_NAME = 'renewal_due'
);
SET @carry_renewal_due = IF(
    @sealed_renewal_due_exists > 0,
    'INSERT INTO workspace_key_departures (workspace_id, feature, user_id, left_at) SELECT workspace_id, feature, NULL, renewal_due FROM workspace_sealed_features WHERE renewal_due IS NOT NULL',
    'SELECT 1'
);
PREPARE stmt FROM @carry_renewal_due;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
SET @drop_renewal_due = IF(
    @sealed_renewal_due_exists > 0,
    'ALTER TABLE workspace_sealed_features DROP COLUMN renewal_due',
    'SELECT 1'
);
PREPARE stmt FROM @drop_renewal_due;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- Une fonctionnalité d'un espace partagé passée de bout en bout : sa clé ne
-- vient plus de l'espace, que le serveur garde, mais de ses membres.
-- `renewal_due` : depuis quand la clé est à renouveler, un membre qui la
-- détenait n'ayant plus le droit d'ouvrir la fonctionnalité.
CREATE TABLE IF NOT EXISTS workspace_sealed_features (
    workspace_id INT         NOT NULL,
    feature      VARCHAR(64) NOT NULL,
    enabled_by   INT         NULL,
    enabled_at   BIGINT      NOT NULL DEFAULT (UNIX_TIMESTAMP()),
    renewal_due  BIGINT      NULL,
    PRIMARY KEY (workspace_id, feature),
    CONSTRAINT fk_workspace_sealed_features_ws FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
    CONSTRAINT fk_workspace_sealed_features_by FOREIGN KEY (enabled_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Les générations de la clé d'une fonctionnalité scellée. `kid` est le rang
-- que portent ses cellules, pris dans la même suite que les clés de l'espace
-- (workspace_client_keys) : un rang n'y désigne jamais deux clés.
CREATE TABLE IF NOT EXISTS workspace_feature_keys (
    id           BIGINT       NOT NULL AUTO_INCREMENT PRIMARY KEY,
    workspace_id INT          NOT NULL,
    feature      VARCHAR(64)  NOT NULL,
    kid          INT UNSIGNED NOT NULL,
    state        VARCHAR(8)   NOT NULL DEFAULT 'current',
    created_by   INT          NULL,
    created      BIGINT       NOT NULL DEFAULT (UNIX_TIMESTAMP()),
    UNIQUE KEY uniq_workspace_feature_keys (workspace_id, kid),
    KEY idx_workspace_feature_keys_feature (workspace_id, feature),
    CONSTRAINT fk_workspace_feature_keys_feature FOREIGN KEY (workspace_id, feature) REFERENCES workspace_sealed_features(workspace_id, feature) ON DELETE CASCADE,
    CONSTRAINT fk_workspace_feature_keys_by FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- L'exemplaire d'une clé scellé pour un membre, que le serveur range sans
-- savoir l'ouvrir. `sender_key` : la clé publique de qui l'a scellé, telle
-- qu'elle était alors, avec laquelle son destinataire l'ouvre.
CREATE TABLE IF NOT EXISTS workspace_member_keys (
    key_id       BIGINT       NOT NULL,
    workspace_id INT          NOT NULL,
    user_id      INT          NOT NULL,
    sealed       VARCHAR(160) NOT NULL,
    sender_key   CHAR(43)     NOT NULL,
    sealed_by    INT          NULL,
    created      BIGINT       NOT NULL DEFAULT (UNIX_TIMESTAMP()),
    PRIMARY KEY (key_id, user_id),
    KEY idx_workspace_member_keys_user (user_id),
    KEY idx_workspace_member_keys_ws (workspace_id),
    CONSTRAINT fk_workspace_member_keys_key FOREIGN KEY (key_id) REFERENCES workspace_feature_keys(id) ON DELETE CASCADE,
    CONSTRAINT fk_workspace_member_keys_ws FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
    CONSTRAINT fk_workspace_member_keys_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_workspace_member_keys_by FOREIGN KEY (sealed_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

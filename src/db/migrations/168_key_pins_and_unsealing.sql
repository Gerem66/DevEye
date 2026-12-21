-- Ce qu'un compte retient des clés des comptes avec qui il partage un espace,
-- scellé par son appareil sous une clé tirée de sa propre paire : illisible
-- ici, et sans objet une fois la paire partie. `revision` : ce qu'un appareil
-- nomme pour remplacer la liste, un autre ayant pu l'écrire entre-temps.
CREATE TABLE IF NOT EXISTS user_identity_pins (
    user_id  INT          NOT NULL PRIMARY KEY,
    sealed   MEDIUMTEXT   NOT NULL,
    revision INT UNSIGNED NOT NULL DEFAULT 1,
    CONSTRAINT fk_user_identity_pins_identity FOREIGN KEY (user_id) REFERENCES user_identity_keys(user_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Les rangs que les clés d'une fonctionnalité ont portés dans un espace, une
-- fois ces clés retirées : un rang ne se redonne pas. `lost` : la clé a été
-- abandonnée sans que ce qu'elle scellait ait pu passer sous une autre.
CREATE TABLE IF NOT EXISTS workspace_spent_keys (
    workspace_id INT          NOT NULL,
    kid          INT UNSIGNED NOT NULL,
    feature      VARCHAR(64)  NOT NULL,
    lost         TINYINT(1)   NOT NULL DEFAULT 0,
    spent_at     BIGINT       NOT NULL DEFAULT (UNIX_TIMESTAMP()),
    PRIMARY KEY (workspace_id, kid),
    CONSTRAINT fk_workspace_spent_keys_ws FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- `unsealing_at` : depuis quand la fonctionnalité repasse sous la clé de
-- l'espace, que le serveur garde. Rejouable : ajout sous garde d'existence.
SET @c = (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'workspace_sealed_features' AND COLUMN_NAME = 'unsealing_at');
SET @s = IF(@c = 0,
    'ALTER TABLE workspace_sealed_features ADD COLUMN unsealing_at BIGINT NULL',
    'SELECT 1');
PREPARE stmt FROM @s; EXECUTE stmt; DEALLOCATE PREPARE stmt;

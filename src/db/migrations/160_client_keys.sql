-- Les clés du navigateur : ce sous quoi l'étage navigateur est scellé. Un
-- appareil les tire et s'en sert, le serveur les garde sans les employer.
-- `wrapped` : sous la clé que l'appareil tire du mot de passe, illisible ici.
-- `recovery_wrapped` : la même clé, sous celle qu'il tire du code de récupération.
-- `escrow` : scellée par la clé serveur, pour un compte sans chiffrement par mot
-- de passe. Une ligne porte `wrapped` ou `escrow`, jamais les deux.
CREATE TABLE IF NOT EXISTS user_client_keys (
    id               BIGINT       AUTO_INCREMENT PRIMARY KEY,
    user_id          INT          NOT NULL,
    kid              INT UNSIGNED NOT NULL,
    -- 'current' | 'retiring'
    state            VARCHAR(8)   NOT NULL DEFAULT 'current',
    wrapped          VARCHAR(128) NULL,
    recovery_wrapped VARCHAR(128) NULL,
    escrow           TEXT         NULL,
    created          BIGINT       NOT NULL DEFAULT (UNIX_TIMESTAMP()),
    UNIQUE KEY uniq_user_client_keys (user_id, kid),
    CONSTRAINT fk_user_client_keys_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Celles d'un espace partagé : toujours scellées par la clé serveur, que tout
-- membre reçoit.
CREATE TABLE IF NOT EXISTS workspace_client_keys (
    id           BIGINT       AUTO_INCREMENT PRIMARY KEY,
    workspace_id INT          NOT NULL,
    kid          INT UNSIGNED NOT NULL,
    state        VARCHAR(8)   NOT NULL DEFAULT 'current',
    escrow       TEXT         NULL,
    created      BIGINT       NOT NULL DEFAULT (UNIX_TIMESTAMP()),
    UNIQUE KEY uniq_workspace_client_keys (workspace_id, kid),
    CONSTRAINT fk_workspace_client_keys_ws FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

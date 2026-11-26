-- Ce que `users.password_hash` vérifie : le mot de passe lui-même ('password',
-- tout compte d'avant), ou la clé de connexion que ses appareils en tirent
-- ('key'). Un compte y passe à sa première connexion, mot de passe en main.
-- Rejouable : ajout sous garde d'existence.
SET @c = (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'auth_scheme');
SET @s = IF(@c = 0,
    "ALTER TABLE users ADD COLUMN auth_scheme ENUM('password', 'key') COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'password' AFTER password_hash",
    'SELECT 1');
PREPARE stmt FROM @s; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Le sel sous lequel tout appareil de l'instance étire un mot de passe en clé
-- de connexion. Public, tiré une fois, jamais changé : le changer fermerait
-- tous les comptes. Une seule ligne.
CREATE TABLE IF NOT EXISTS server_auth_salt (
    id   TINYINT    NOT NULL PRIMARY KEY DEFAULT 1,
    salt BINARY(16) NOT NULL,
    CONSTRAINT chk_server_auth_salt_single CHECK (id = 1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

INSERT IGNORE INTO server_auth_salt (id, salt) VALUES (1, RANDOM_BYTES(16));

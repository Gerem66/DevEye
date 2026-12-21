-- La cle d un tableau chiffre de bout en bout : une cellule de l etage
-- navigateur, scellee par l appareil, que le serveur range sans la lire.
-- NULL : un tableau ordinaire. Sous cette cle, l appareil scelle le titre,
-- chaque element, l apercu et les images : le serveur n en garde que les
-- blobs, sous ses propres cles comme pour un tableau ordinaire.
--
-- Rejouable : sonde d existence, puis ajout sous garde. MySQL ne connait pas
-- ADD COLUMN IF NOT EXISTS.

SET @has_column = (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME = 'ft_whiteboard_boards'
      AND COLUMN_NAME = 'board_key');

SET @s = IF(@has_column = 0,
    'ALTER TABLE ft_whiteboard_boards ADD COLUMN board_key VARCHAR(255) NULL AFTER theme',
    'SELECT 1');
PREPARE stmt FROM @s; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Le rang de la cle d etage sous laquelle la cle d un tableau chiffre a ete
-- tiree. NULL : un tableau ordinaire. La cellule board_key suit la cle de
-- l etage quand elle change, ce rang ne bouge pas : leur ecart dit qu un
-- membre parti, ou le serveur, a pu tenir la cle du tableau, et qu elle est a
-- tirer de nouveau.
--
-- Rejouable : sonde d existence, puis ajout sous garde. MySQL ne connait pas
-- ADD COLUMN IF NOT EXISTS.

SET @has_column = (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME = 'ft_whiteboard_boards'
      AND COLUMN_NAME = 'key_kid');

SET @s = IF(@has_column = 0,
    'ALTER TABLE ft_whiteboard_boards ADD COLUMN key_kid INT UNSIGNED NULL AFTER board_key',
    'SELECT 1');
PREPARE stmt FROM @s; EXECUTE stmt; DEALLOCATE PREPARE stmt;

UPDATE ft_whiteboard_boards
   SET key_kid = CAST(SUBSTRING_INDEX(SUBSTRING_INDEX(board_key, '.', 2), '.', -1) AS UNSIGNED)
 WHERE board_key IS NOT NULL AND key_kid IS NULL;

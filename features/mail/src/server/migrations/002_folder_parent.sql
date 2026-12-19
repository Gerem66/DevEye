-- Le dossier qui contient un dossier, tel que le serveur de mail le liste :
-- l'arbre des dossiers s'y lit. NULL à la racine, et quand le parent n'est pas
-- un dossier qu'on ouvre (le conteneur de Gmail).
--
-- Rejouable : la colonne et sa clé sont gardées par la lecture
-- d'INFORMATION_SCHEMA.
SET @c = (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mail_folders' AND COLUMN_NAME = 'parent_id');
SET @s = IF(@c = 0,
    'ALTER TABLE mail_folders ADD COLUMN parent_id INT NULL AFTER account_id',
    'SELECT 1');
PREPARE stmt FROM @s; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @c = (SELECT COUNT(*) FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS
          WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'mail_folders'
            AND CONSTRAINT_NAME = 'fk_mail_folder_parent');
SET @s = IF(@c = 0,
    'ALTER TABLE mail_folders ADD CONSTRAINT fk_mail_folder_parent FOREIGN KEY (parent_id) REFERENCES mail_folders(id) ON DELETE SET NULL',
    'SELECT 1');
PREPARE stmt FROM @s; EXECUTE stmt; DEALLOCATE PREPARE stmt;

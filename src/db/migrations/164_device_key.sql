-- La clé publique que l'agent d'un appareil annonce (X25519, base64 de 32
-- octets) et la seconde où le serveur l'a vue pour la première fois. Elle se
-- compare dans le code, jamais ici : la collation ignore la casse, pas le
-- base64. Rejouable : ajout sous garde d'existence.
SET @c = (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'devices' AND COLUMN_NAME = 'device_key');
SET @s = IF(@c = 0,
    'ALTER TABLE devices ADD COLUMN device_key CHAR(44) COLLATE utf8mb4_general_ci NULL, ADD COLUMN device_key_at BIGINT NULL',
    'SELECT 1');
PREPARE stmt FROM @s; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- CloudSync tenait cette clé dans sa propre table : là où elle existe, ses
-- lignes sont recopiées ici, et le module la retire ensuite. C'est la même
-- clé, ce qui était scellé pour un appareil reste valable. La recopie est
-- ici parce qu'une migration de module ne touche pas une table du socle.
SET @t = (SELECT COUNT(*) FROM INFORMATION_SCHEMA.TABLES
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'ft_cloudsync_device_keys');
SET @s = IF(@t = 1,
    'UPDATE devices d JOIN ft_cloudsync_device_keys k ON k.device_id = d.id SET d.device_key = k.public_key, d.device_key_at = k.updated WHERE d.device_key IS NULL',
    'SELECT 1');
PREPARE stmt FROM @s; EXECUTE stmt; DEALLOCATE PREPARE stmt;

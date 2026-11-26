-- Le mode 'private' de `feature_kv` devient 'session', comme l'étage du SDK
-- qu'il nomme. L'enum s'élargit, les lignes passent, puis l'ancienne valeur
-- sort : chaque geste se rejoue sans effet.
ALTER TABLE feature_kv
    MODIFY mode ENUM('server', 'private', 'session', 'none')
    COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'server';

UPDATE feature_kv SET mode = 'session' WHERE mode = 'private';

ALTER TABLE feature_kv
    MODIFY mode ENUM('server', 'session', 'none')
    COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'server';

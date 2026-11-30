-- Le contenu d'une note s'élargit : une note privée devient une cellule
-- scellée par le navigateur, plus longue de quelques caractères que le
-- contenu d'où elle vient. Une note à la limite du TEXT ne serait plus
-- rangée. Se rejoue sans effet.
ALTER TABLE notes
    MODIFY content MEDIUMTEXT COLLATE utf8mb4_general_ci NOT NULL;

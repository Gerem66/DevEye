-- Le contenu chiffre de l'arbre d'un projet s'elargit. Une cellule scellee par
-- le navigateur est plus longue de quelques caracteres que le contenu d'ou
-- elle vient, et une carte ou un profil aux bornes de leur contrat ne
-- tenaient deja pas dans un TEXT.
--
-- Rejouable : chaque MODIFY repose le meme type.

ALTER TABLE projects MODIFY content MEDIUMTEXT COLLATE utf8mb4_general_ci NOT NULL;
ALTER TABLE project_columns MODIFY content MEDIUMTEXT COLLATE utf8mb4_general_ci NOT NULL;
ALTER TABLE project_cards MODIFY content MEDIUMTEXT COLLATE utf8mb4_general_ci NOT NULL;
ALTER TABLE project_milestones MODIFY content MEDIUMTEXT COLLATE utf8mb4_general_ci NOT NULL;
ALTER TABLE project_messages MODIFY content MEDIUMTEXT COLLATE utf8mb4_general_ci NOT NULL;
ALTER TABLE project_events MODIFY content MEDIUMTEXT COLLATE utf8mb4_general_ci NOT NULL;

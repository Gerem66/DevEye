-- Les règles de tri d'une boîte : une recherche, et le dossier où partent les
-- messages de la boîte de réception qui lui correspondent. La recherche est
-- chiffrée sous le codec du compte, comme le nom des dossiers.
--
-- folder_id se vide quand le dossier quitte le cache (renommé ou supprimé
-- depuis un autre client) : la règle reste, dite sans dossier, au lieu de
-- disparaître sans bruit.

CREATE TABLE IF NOT EXISTS ft_mail_rules (
    id         INT        NOT NULL AUTO_INCREMENT,
    account_id INT        NOT NULL,
    folder_id  INT        NULL,
    query_enc  TEXT       NOT NULL,
    mark_read  TINYINT    NOT NULL DEFAULT 0,
    enabled    TINYINT    NOT NULL DEFAULT 1,
    created    BIGINT     NOT NULL DEFAULT (UNIX_TIMESTAMP()),
    PRIMARY KEY (id),
    KEY idx_ft_mail_rules_account (account_id),
    KEY idx_ft_mail_rules_folder (folder_id),
    CONSTRAINT fk_ft_mail_rules_account FOREIGN KEY (account_id) REFERENCES mail_accounts(id) ON DELETE CASCADE,
    CONSTRAINT fk_ft_mail_rules_folder FOREIGN KEY (folder_id) REFERENCES mail_folders(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

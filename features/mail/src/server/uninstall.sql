-- Seules les tables au préfixe du module partent. Les tables mail_accounts,
-- mail_folders, mail_messages et mail_settings sont des données de
-- l'application et restent en place.
DROP TABLE IF EXISTS ft_mail_bodies;
DROP TABLE IF EXISTS ft_mail_rules;

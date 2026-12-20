-- La paire de clés d'un compte : ce pour quoi un autre compte scelle. Son
-- appareil la tire, le serveur donne la moitié publique à qui la demande et
-- range la moitié privée sans savoir l'ouvrir.
-- `wrapped` : sous la clé que l'appareil tire du mot de passe.
-- `recovery_wrapped` : la même, sous celle qu'il tire du code de récupération.
CREATE TABLE IF NOT EXISTS user_identity_keys (
    user_id          INT          NOT NULL PRIMARY KEY,
    public_key       CHAR(43)     NOT NULL,
    wrapped          VARCHAR(128) NOT NULL,
    recovery_wrapped VARCHAR(128) NULL,
    created          BIGINT       NOT NULL DEFAULT (UNIX_TIMESTAMP()),
    CONSTRAINT fk_user_identity_keys_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

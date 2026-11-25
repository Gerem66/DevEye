-- Une clé DKIM appartient à l'espace qui déclare son domaine. Celle qu'un espace
-- a laissée en retirant un domaine revient à qui le déclare aujourd'hui, pour que
-- son courrier reste signé par la clé qu'il a publiée, et disparaît sinon.
UPDATE ft_mailserver_domain_keys k
  JOIN feature_domains d ON d.feature = 'mailserver' AND d.host = k.host
   SET k.workspace_id = d.workspace_id
 WHERE k.workspace_id <> d.workspace_id;

DELETE k FROM ft_mailserver_domain_keys k
  LEFT JOIN feature_domains d ON d.feature = 'mailserver' AND d.host = k.host
 WHERE d.id IS NULL;

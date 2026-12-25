export type ChangeKind = 'added' | 'improved' | 'fixed' | 'removed';

export interface ChangelogEntry {
    version: string;
    date: string;
    changes: { kind: ChangeKind; text: string }[];
}

/**
 * Les notes de version, la plus récente en tête. La première porte la version de
 * `package.json` (`npm run check:changelog`).
 */
export const CHANGELOG: readonly ChangelogEntry[] = [
    {
        version: '0.28.0',
        date: '2026-12-25',
        changes: [
            {
                kind: 'added',
                text: 'Sécurité : avec le chiffrement par mot de passe, le coffre de mots de passe, les notes privées, les projets confidentiels et les signatures PDF sont chiffrés dans le navigateur ; le serveur les range sans pouvoir les lire, à aucun moment, et l’export des données les sort dans une seconde archive, écrite par le navigateur, à décompresser au même endroit que la première'
            },
            {
                kind: 'improved',
                text: 'Connexion : passé la première connexion sur cette version, le mot de passe ne quitte plus le navigateur, ni pour se connecter ni pour confirmer une action ; un compte chiffré qui a un code de récupération en reçoit un nouveau, à noter avant de continuer, et la page de connexion dit pourquoi elle refuse'
            },
            {
                kind: 'added',
                text: 'Mots de passe : le coffre d’un espace partagé peut être chiffré de bout en bout, depuis l’onglet Chiffrement de ses réglages ; seuls les membres qui ont activé le chiffrement par mot de passe l’ouvrent, sa clé change quand l’un d’eux perd l’accès, et l’empreinte de la clé de chaque compte se compare dans Sécurité et dans la liste des membres'
            },
            {
                kind: 'added',
                text: 'Tableau blanc : avec le chiffrement par mot de passe, « Nouveau tableau chiffré » crée un tableau chiffré de bout en bout, dans l’espace personnel ou dans un espace partagé qui l’a activé ; son titre, son dessin, ses images et les curseurs restent illisibles pour le serveur, et il se copie, se déplace, se duplique et s’exporte par le navigateur'
            },
            {
                kind: 'improved',
                text: 'Appareils et CloudSync : le terminal, l’explorateur de fichiers et les journaux d’une machine sont chiffrés jusqu’à elle, et sa clé se compare avec celle qu’affiche l’agent ; tous trois demandent un agent à jour, qui se met à jour depuis la fiche de la machine, le terminal affiche plus vite une longue sortie et un gros fichier se télécharge sans tenir en mémoire'
            },
            {
                kind: 'added',
                text: 'Mail : les dossiers s’affichent en arbre, par ordre alphabétique, et se rangent par « Ranger dans… » ; la recherche comprend des mots-clés (de:, objet:, est:nonlu, avant:…) avec une barre de filtres et une aide, les messages cochés se déplacent dans un dossier, et une règle de tri créée depuis une recherche range les nouveaux messages à chaque relève'
            },
            {
                kind: 'fixed',
                text: 'Appareils et Uptime : le ménage des anciennes mesures ne retarde plus les relevés des agents ni des sondes, une machine restée connectée longtemps ne perd plus sa liaison, le code de l’application donné à la connexion n’est pas redemandé au premier terminal, la barre de défilement du terminal se saisit à la souris, et l’avertissement « Agents non à jour » ne s’affiche plus qu’aux administrateurs et aux modérateurs'
            },
            {
                kind: 'fixed',
                text: 'Mail, Notes, Tableau blanc et Sentinelle : une boîte dont la connexion tombe n’arrête plus le serveur, un enregistrement refusé ne perd plus le texte d’une note, un texte en cours de frappe ne disparaît plus chez les autres participants d’un tableau, et clore ou rouvrir un constat demande le droit d’écrire sur la machine'
            }
        ]
    },
    {
        version: '0.27.2',
        date: '2026-11-25',
        changes: [
            {
                kind: 'added',
                text: 'Bases de données : dans votre espace personnel, une base peut être « Protégée » par votre mot de passe, à sa création ou dans l’onglet Chiffrement de ses réglages ; session verrouillée, le serveur ne peut plus s’y connecter, et elle n’a alors ni relevé automatique, ni alerte, ni sauvegarde'
            },
            {
                kind: 'improved',
                text: 'Appareils : une machine que vous reliez n’est que surveillée tant que vous ne lui donnez pas d’autres droits, et la fenêtre d’appairage propose « Surveillance seule » d’abord ; le terminal root devient un droit à part, qui se ferme sur les machines déjà reliées à la mise à jour de leur agent, jusqu’à ce que vous nommiez un compte dans les réglages du terminal ou le rouvriez depuis la machine'
            },
            {
                kind: 'improved',
                text: 'Sécurité : une note privée, un projet confidentiel et une boîte mail protégée ne se proposent plus qu’aux comptes qui ont activé le chiffrement par mot de passe, sans lequel le serveur pouvait les lire, et les champs d’identifiants rappellent que le serveur garde de quoi les relire ; ce que la base de données garde pour reconnaître un nom, un auteur ou un constat sans le déchiffrer ne permet plus de le deviner ni de le rapprocher d’un autre espace'
            },
            {
                kind: 'improved',
                text: 'Abonnement : une offre sur mesure s’affiche sous son nom, avec sa carte à son prix et sa colonne dans le comparatif'
            },
            {
                kind: 'fixed',
                text: 'Appareils, Mail et CloudSync : les fichiers, les journaux, l’état Docker et les mises à jour d’une machine, comme l’avancement d’une relève de courrier ou d’un partage, ne sont plus envoyés qu’aux membres qui ont le droit de les demander ; un changement de rôle ne fait plus perdre la sortie d’un terminal, et « Rafraîchir maintenant » ne vide plus la liste des processus'
            },
            {
                kind: 'fixed',
                text: 'Finances et Facturation : un relevé CSV hors norme (montant démesuré, année abrégée, cellule pleine de guillemets, très long fichier) ne fige plus l’onglet et ne fait plus refuser tout l’import, et une date qui n’existe pas est refusée à la saisie au lieu d’échouer en erreur'
            },
            {
                kind: 'fixed',
                text: 'Tableau blanc : retirer le partage d’un tableau ferme aussitôt la séance de l’espace qui le suivait, qui pouvait encore y dessiner'
            },
            {
                kind: 'fixed',
                text: 'Serveur mail : un message fabriqué pour saturer le serveur, par des milliers de parties ou des en-têtes démesurés, est désormais borné à la lecture ou refusé à la remise'
            }
        ]
    },
    {
        version: '0.27.1',
        date: '2026-11-22',
        changes: [
            {
                kind: 'added',
                text: 'Connexion : vous pouvez vous connecter avec votre adresse mail comme avec votre nom d’utilisateur, et « Mot de passe oublié ? » vous envoie un lien pour en choisir un nouveau ; un compte chiffré par mot de passe demande alors son code de récupération, que la page Sécurité crée ou refait'
            },
            {
                kind: 'added',
                text: 'Espace de travail : un rôle peut ouvrir « Toutes les fonctionnalités », y compris celles installées après lui, et ajouter une tuile qu’un rôle n’ouvre pas demande d’abord qui y aura accès'
            },
            {
                kind: 'added',
                text: 'Projets : un bouton copie les sous-tâches d’une tâche en liste de cases à cocher Markdown, avec leurs assignés'
            },
            {
                kind: 'improved',
                text: 'Bases de données : la fiche d’une base tient en deux onglets, Vue d’ensemble et Tables, et relève la base dès son ouverture ; indicateurs et alertes se gèrent directement sur la fiche, et autres améliorations de l’interface'
            },
            {
                kind: 'improved',
                text: 'Appareils : la liste des sources des journaux s’ouvre en grand, s’agrandit en tirant son coin et garde sa taille'
            },
            {
                kind: 'fixed',
                text: 'Bases de données : modifier une ligne n’écrit plus que les champs changés, sans remplacer une colonne binaire par son aperçu, une colonne à valeur par défaut garde ce défaut à l’ajout d’une ligne, le seuil d’une alerte accepte une décimale, et une base jointe par un appareil ne s’annonce plus « via SOCKS »'
            },
            {
                kind: 'fixed',
                text: 'Abonnement : un abonné voit de nouveau les offres et leur comparatif, la sienne marquée'
            },
            {
                kind: 'fixed',
                text: 'Veille CVE : un élément momentanément illisible, comme un appareil qui redémarre, se relit une minute après au lieu d’une heure, et un appareil hors ligne se réanalyse dès son retour'
            }
        ]
    },
    {
        version: '0.27.0',
        date: '2026-11-18',
        changes: [
            {
                kind: 'added',
                text: 'Stores : une nouvelle fonctionnalité pour suivre vos apps sur l’App Store et Google Play, avec leurs téléchargements par pays, leurs notes, leurs avis et vos réponses, leurs revenus, leurs versions et leur stabilité, une vue d’ensemble de toutes vos apps et un onglet Stores dans les projets'
            },
            {
                kind: 'added',
                text: 'Veille CVE : la veille surveille désormais ce que votre espace fait tourner (dépôts Git, système, paquets et conteneurs des appareils, bases de données, déploiements Dokploy) et vous alerte une fois par faille qui le touche ; Audit lui laisse les dépendances et les outils de vos dépôts et n’analyse plus que les secrets et le code'
            },
            {
                kind: 'added',
                text: 'Veille CVE : un onglet Obsolescence liste les logiciels en fin de vie, avec une alerte trente jours avant, les paquets dépréciés et les dépendances en retard d’une version majeure, et la recherche trouve les fins de vie d’un logiciel (« node 18 ») ou les failles d’une version précise (« nginx 1.25.3 »)'
            },
            {
                kind: 'added',
                text: 'Barre du haut : les opérations longues (copie, sauvegarde, conversion, déploiement, mise à jour d’un appareil, point de restauration CloudSync, import d’un relevé…) se réduisent dans une puce qui suit leur avancement jusqu’au résultat, même après un rechargement de la page'
            },
            {
                kind: 'added',
                text: 'Uptime, Sauvegardes, Déploiements, Bases de données et Sentinelle : un bandeau signale ce qui ne prévient personne et mène à l’onglet Notifications ; il se ferme page par page, « Alertes masquées » dans le Profil les réaffiche, et une sauvegarde en échec envoie enfin son alerte'
            },
            {
                kind: 'added',
                text: 'Bases de données : des indicateurs, chacun une requête qui rend un nombre, s’affichent en tuiles sur la fiche d’une base, et chacun ouvre une alerte déjà remplie de sa requête'
            },
            {
                kind: 'added',
                text: 'Déploiements : un bouton teste un accès Dokploy ou GitHub, déjà enregistré ou avant de l’enregistrer, et dit ce que la clé voit'
            },
            {
                kind: 'improved',
                text: 'Uptime : le contrôle d’intégrité d’un site accepte des dossiers exclus, et propose ses plus gros dossiers'
            },
            {
                kind: 'fixed',
                text: 'CloudSync : sur Linux, l’agent rend la mémoire de chaque analyse au lieu de monter jusqu’à plusieurs gigaoctets, et les versions « exclu du cloud » d’un fichier revenu ne comptent plus dans votre stockage'
            }
        ]
    },
    {
        version: '0.26.1',
        date: '2026-11-10',
        changes: [
            {
                kind: 'fixed',
                text: 'Veille CVE : le fil des vulnérabilités se met de nouveau à jour'
            },
            {
                kind: 'fixed',
                text: 'Appareils : « Enrôler vers un autre espace » et « Copier vers » proposent les bons espaces depuis un autre serveur DevEye'
            },
            {
                kind: 'fixed',
                text: 'Un onglet resté ouvert pendant une mise à jour ne reste plus bloqué'
            }
        ]
    },
    {
        version: '0.26.0',
        date: '2026-11-10',
        changes: [
            {
                kind: 'added',
                text: 'Tableau blanc : une nouvelle fonctionnalité pour dessiner des schémas à plusieurs en direct, avec un fond et un thème par tableau, l’import et l’export Excalidraw et l’export en image (PNG, JPEG, WebP ou SVG) ; les tableaux disposent de 100 Mo en gratuit et de 2 Go en Pro'
            },
            {
                kind: 'added',
                text: 'PDF : une nouvelle fonctionnalité pour assembler, réordonner et faire pivoter des pages, signer et annoter, extraire le texte, remplir un formulaire, numéroter les pages, ajouter un filigrane ou un mot de passe et lire le texte, sans que le document quitte votre navigateur ; vos signatures et vos encres se gardent sur le compte'
            },
            {
                kind: 'added',
                text: 'Appareils : l’agent se met en pause depuis le menu Agent ou depuis son icône dans la barre des tâches (ou via le binaire directement, CLI)'
            },
            {
                kind: 'added',
                text: 'Appareils : une machine peut être reliée à plusieurs serveurs DevEye, et « Enrôler vers un autre espace », sous le Partage d’un appareil, donne la commande qui la relie à un espace d’une autre instance'
            },
            {
                kind: 'fixed',
                text: 'CloudSync : un fichier modifié pendant son envoi puis revenu à la version du cloud ne reste plus signalé en erreur'
            }
        ]
    },
    {
        version: '0.25.6',
        date: '2026-11-02',
        changes: [
            {
                kind: 'improved',
                text: 'CloudSync : exclure un gros dossier, comme un .git, ne bloque plus le partage pendant des heures, et un dossier tout juste créé n’est plus signalé à tort'
            },
            {
                kind: 'added',
                text: 'CloudSync : le Journal montre le dossier complet de chaque fichier, renomme en un clic deux fichiers au même nom à l’accent près, et « Ne pas synchroniser » écarte d’un coup les dossiers sensibles'
            }
        ]
    },
    {
        version: '0.25.5',
        date: '2026-11-01',
        changes: [
            {
                kind: 'added',
                text: 'CloudSync : un partage peut envoyer à ses appareils les dossiers sensibles (.ssh, dossiers de démarrage, fichiers du shell) en décochant une case de l’onglet Général, après confirmation et avec le Terminal distant autorisé sur chaque appareil ; le Journal propose « Synchroniser » sur un fichier ainsi retenu'
            },
            {
                kind: 'added',
                text: 'Appareils : les mises à jour du système se font aussi sur Fedora Atomic, avec l’avis de redémarrage tant qu’une mise à jour attend, et « Mettre à jour » patiente jusqu’à ce que chaque outil ait fini de compter'
            },
            {
                kind: 'improved',
                text: 'Projets : sur la frise, une barre déplaçable se détache du fond au survol, pour ne plus la confondre avec la frise qu’on fait défiler'
            },
            {
                kind: 'fixed',
                text: 'Notes : un bloc ajouté par « + » se place sous le bloc sélectionné au lieu de la fin de la note, les flèches haut et bas s’arrêtent sur une ligne vide avec le curseur en début de ligne, et la poubelle d’un titre s’aligne sur sa poignée'
            }
        ]
    },
    {
        version: '0.25.4',
        date: '2026-11-01',
        changes: [
            {
                kind: 'added',
                text: 'CloudSync : un fichier refusé à cause de son nom se renomme depuis le Journal, avec un nom compatible déjà proposé, et « Supprimer le fichier » fonctionne désormais sur ces noms'
            },
            {
                kind: 'improved',
                text: 'CloudSync : les petits fichiers se transfèrent bien plus vite, un fichier en erreur ne relance plus une analyse complète à chaque synchronisation, et la suppression d’un grand partage montre son avancement au lieu d’échouer'
            },
            {
                kind: 'improved',
                text: 'Projets : sur la frise, un jalon posé se déplace à la souris et les cartes sans date se rangent par jalon avec leurs responsables ; la page publique occupe toute la largeur de l’écran'
            },
            { kind: 'improved', text: 'Mots de passe : la recherche est prête à la saisie dès l’ouverture du coffre' }
        ]
    },
    {
        version: '0.25.3',
        date: '2026-10-29',
        changes: [
            {
                kind: 'added',
                text: 'Mail : des cases sur les messages et une barre d’actions pour marquer une sélection ou tout un dossier d’un coup, les dossiers se créent, se renomment et se suppriment depuis le menu ⋯ de l’arbre'
            },
            {
                kind: 'improved',
                text: 'Mail : les messages récents d’un dossier se gardent sept jours et s’ouvrent sans attendre le serveur, ouvrir un message plus ancien n’ouvre plus qu’une connexion, et lu/non lu bascule sans délai'
            },
            {
                kind: 'improved',
                text: 'CloudSync : une synchronisation ne relit que ce qui a bougé depuis la précédente, sur l’appareil comme sur le serveur, et les dossiers à exclure proposés par le panneau ne se recalculent plus à chaque instant'
            },
            {
                kind: 'fixed',
                text: 'Mail : un dossier supprimé sur le serveur disparaît de la liste, au lieu de bloquer la relève et d’afficher « reconnexion requise » sur une boîte qui va bien'
            }
        ]
    },
    {
        version: '0.25.2',
        date: '2026-10-28',
        changes: [
            {
                kind: 'added',
                text: 'Modération : les modérateurs interdisent des fichiers par empreinte et par motif de nom'
            },
            {
                kind: 'added',
                text: 'CloudSync : une exclusion ajoutée pendant une synchronisation s’applique sans attendre sa fin, les dossiers connus présents dans le partage (node_modules, .git…) se proposent avec leur poids et s’excluent en libérant l’espace, et « Afficher les erreurs pendant le transfert », désactivé par défaut, garde la carte calme tant qu’une synchronisation tourne'
            },
            {
                kind: 'improved',
                text: 'Uptime : un écart d’intégrité ne rend plus un site indisponible, ni pour vous ni sur la page de statut ; « Accepter la version actuelle » demande s’il s’agit d’une mise à jour ou d’un site réparé, chaque fichier d’un écart se lit depuis la fiche, et le détail d’un incident ou d’une lecture s’ouvre dans une fenêtre'
            },
            {
                kind: 'fixed',
                text: 'CloudSync : l’estimation du temps restant se lisse sur trente secondes et s’arrondit, au lieu de changer du tout au tout à chaque seconde'
            }
        ]
    },
    {
        version: '0.25.1',
        date: '2026-10-19',
        changes: [
            {
                kind: 'added',
                text: 'Sécurité : la page se range en trois groupes, Connexion, Double authentification et Chiffrement, chacun avec son niveau ; les navigateurs de confiance se gèrent dans une fenêtre, et l’historique des connexions des trente derniers jours permet de déconnecter les autres appareils'
            },
            {
                kind: 'added',
                text: 'Appareils : un appareil hors ligne propose « Reconnecter l’agent », avec les commandes à lancer sur la machine selon son système, et « Télécharger l’agent » donne l’empreinte SHA-256 du fichier pour le vérifier'
            },
            {
                kind: 'added',
                text: 'Audience : « Conserver les réponses » règle combien de temps les réponses d’un formulaire sont gardées, un an par défaut, de 30 jours à 3 ans ; ensuite seuls les comptes restent, jamais un nom ni une adresse'
            },
            {
                kind: 'improved',
                text: 'Toutes les fonctionnalités : un échec s’affiche en haut de la vue ou de la fenêtre, propose « Signaler » quand vous n’y pouvez rien, et ne se cache plus derrière une liste vide, un « Chargement… » sans fin ou des réglages par défaut'
            },
            {
                kind: 'improved',
                text: 'Uptime, Appareils et CloudSync : Uptime garde au plus deux ans de détail, Appareils un an et CloudSync 365 jours de points de restauration, au-delà réservé aux administrateurs ; vos signalements perdent au bout de trois ans ce qui vous identifie'
            },
            {
                kind: 'improved',
                text: 'Serveur mail : un certificat périmé ou au mauvais nom ne remplace plus le bon, l’onglet Général signale son défaut, les administrateurs sont prévenus avant son expiration, et les connexions chiffrées suivent les recommandations actuelles'
            },
            {
                kind: 'improved',
                text: 'Audit : les alertes situent le dépôt, le fichier et l’avis, avec la version qui corrige'
            },
            { kind: 'fixed', text: 'Mail : le bandeau d’une boîte reconnectée disparaît sans rouvrir Mail' }
        ]
    },
    {
        version: '0.25.0',
        date: '2026-10-12',
        changes: [
            {
                kind: 'added',
                text: 'Sécurité : une connexion depuis un navigateur inconnu demande un code reçu par mail, puis par SMS si vous avez vérifié votre numéro ; « Faire confiance à ce navigateur » vous en dispense 90 jours, et l’onglet Sécurité liste ces navigateurs'
            },
            {
                kind: 'added',
                text: 'Sécurité : agir sur une machine (terminal, fichiers, conteneurs, paquets, CloudSync, appairage) demande la double authentification et un code de l’application saisi récemment, pendant un délai réglable dans Sécurité'
            },
            {
                kind: 'added',
                text: 'Espace de travail : rejoindre un espace passe par une invitation à accepter ou refuser depuis le menu des espaces, valable quatorze jours ; qui gère les membres voit les invitations en attente et les annule, et l’exclusion d’un membre liste les partages qu’il emporte'
            },
            {
                kind: 'improved',
                text: 'Liens courts : un bouton Actualiser relit les chiffres sans attendre la relecture automatique'
            },
            {
                kind: 'fixed',
                text: 'Sécurité : des sessions révoquées qui ne renaissent plus, des rôles qui ne dépassent jamais celui de leur auteur, des copies d’éléments sans mot de passe ni jeton, des secrets qui ne suivent plus une adresse changée, des consentements Google, Microsoft et bancaires qui restent dans votre session, et des pièces jointes de Mail, exports CSV, agents et pages publiques de Rendez-vous durcis'
            },
            { kind: 'fixed', text: 'Mail : un message dont la date est illisible ne bloque plus la relève de la boîte' }
        ]
    },
    {
        version: '0.24.6',
        date: '2026-10-11',
        changes: [
            {
                kind: 'added',
                text: 'Liens courts : raccourcissez un lien et suivez ses visites (sites d’origine, pays, appareils), avec mot de passe, date de fin, QR code et destination par appareil, jusqu’à 1 lien et 100 visites par mois avec l’offre Gratuite, 100 liens et 100 000 visites avec l’offre Pro'
            },
            {
                kind: 'fixed',
                text: 'Espace de travail : un membre actif ne paraît plus absent depuis des jours, « vu » suit sa dernière visite et non sa dernière saisie du mot de passe'
            },
            {
                kind: 'improved',
                text: 'Météo : la ville principale se supprime aussi, et le bouton « + » garde le curseur dans le champ de recherche'
            },
            { kind: 'fixed', text: 'Accueil : la recherche de « Ajouter à l’accueil » ignore la casse et les accents' }
        ]
    },
    {
        version: '0.24.5',
        date: '2026-10-09',
        changes: [
            {
                kind: 'added',
                text: 'Uptime : un onglet Intégrité dans les réglages d’un service, qui peut accepter sans alerte les changements de fichiers apportés par un déploiement réussi, repéré dans vos projets, vos déploiements, vos dépôts Git ou par une adresse que votre CI appelle'
            },
            {
                kind: 'added',
                text: 'Uptime : sur la fiche d’un service, le journal des intégrités s’affiche à côté de celui des mesures, avec chaque relecture des fichiers et le détail d’un écart'
            },
            {
                kind: 'fixed',
                text: 'Uptime : les journaux d’un service partagé depuis un autre espace affichent de nouveau leurs messages d’erreur'
            }
        ]
    },
    {
        version: '0.24.4',
        date: '2026-10-09',
        changes: [
            {
                kind: 'improved',
                text: 'L’en-tête de chaque fonctionnalité, avec ses onglets, reste visible en haut quand vous faites défiler'
            },
            {
                kind: 'improved',
                text: 'Uptime : la vérification des fichiers devient une option de chaque service, à son propre rythme, au lieu d’un type de contrôle à part'
            },
            {
                kind: 'fixed',
                text: 'Mail : changer de mode d’affichage avec un message ouvert ne dérègle plus l’apparence du reste de l’app'
            }
        ]
    },
    {
        version: '0.24.3',
        date: '2026-10-09',
        changes: [
            {
                kind: 'added',
                text: 'Audit : vos dépôts de Git s’analysent directement, sur une fiche refaite avec l’historique des rapports, les constats légitimes mis de côté et l’export en Markdown ou SARIF'
            },
            {
                kind: 'improved',
                text: 'Audit : des règles bien plus fiables et de nouvelles familles (jetons de services, workflows GitHub, cookies), vingt formats de dépendances, et les failles connues des outils (images Docker, versions de Node ou de Python)'
            },
            {
                kind: 'added',
                text: 'Audit : la recherche approfondie dans tout l’historique d’un dépôt, à la main ou automatique, et l’analyse à chaque commit, avec l’offre Pro'
            },
            {
                kind: 'added',
                text: 'Sauvegardes : toutes les catégories dans « Quoi sauvegarder », les adresses du Serveur mail, les dossiers hébergés et les volumes Docker en plus, et une sauvegarde ne lit que ce que son auteur a le droit de lire'
            },
            {
                kind: 'added',
                text: 'Accueil : une carte « Ajouter une fonctionnalité » au bout de chaque section, à masquer depuis le Profil'
            },
            {
                kind: 'improved',
                text: 'Une fonctionnalité réservée à l’offre Pro le dit et mène à l’offre, au lieu d’annoncer une limite de 0 atteinte'
            },
            { kind: 'fixed', text: 'Autres ajustements graphiques' }
        ]
    },
    {
        version: '0.24.2',
        date: '2026-10-07',
        changes: [
            {
                kind: 'added',
                text: 'Projets : une recherche sur le tableau, les tâches archivées dans l’historique, et la popup d’une tâche qui s’ouvre d’un seul mouvement'
            },
            {
                kind: 'fixed',
                text: 'Sentinelle : bien moins de fausses alertes (appareil éteint, ports dynamiques, fichiers livrés par un paquet), et les constats d’une même règle se règlent d’un geste'
            },
            {
                kind: 'fixed',
                text: 'Abonnement : une résiliation faite depuis le portail de paiement s’affiche comme telle, et l’historique des paiements reste visible après'
            },
            {
                kind: 'improved',
                text: 'Hébergement : l’adresse d’un dossier sous son titre, et un bandeau pour créer la première quand il n’en a pas'
            },
            {
                kind: 'fixed',
                text: 'Inscription : l’erreur s’affiche sur le bon champ, et la coche de réussite n’est plus un disque plein'
            },
            { kind: 'fixed', text: 'Un téléchargement ne coupe plus les mises à jour en direct sous Firefox' },
            {
                kind: 'fixed',
                text: 'Valider une confirmation par Entrée ne valide plus aussi la fenêtre qui est dessous'
            }
        ]
    },
    {
        version: '0.24.1',
        date: '2026-10-06',
        changes: [
            {
                kind: 'fixed',
                text: 'Une vue refermée ne se rouvre plus d’elle-même après un passage par une tuile d’appareil ou un lien vers une autre fonctionnalité'
            },
            {
                kind: 'fixed',
                text: 'Mail, Appareils, Git et Abonnement : un échec ne relance plus la requête (quand la fin de la vue est atteinte) en boucle et Mail propose « Réessayer »'
            },
            {
                kind: 'improved',
                text: 'Appareils : supprimer un appareil retire aussi le service et l’icône de son agent'
            },
            {
                kind: 'fixed',
                text: 'Auto-hébergement : changer la clé du serveur ne rend plus illisibles les fichiers hébergés'
            }
        ]
    },
    {
        version: '0.24.0',
        date: '2026-10-06',
        changes: [
            {
                kind: 'added',
                text: 'Thème clair, choisi par appareil dans le Profil, ou qui suit le lever et le coucher du soleil'
            },
            {
                kind: 'added',
                text: 'Facturation : acompte annoncé sur un devis, et documents à dupliquer, archiver ou copier vers un autre espace'
            },
            {
                kind: 'improved',
                text: 'Facturation : pages repensées, mobile compris, désignations sur plusieurs lignes et total juste des brouillons'
            },
            { kind: 'added', text: 'Mail : images distantes autorisées pour toute une boîte' },
            { kind: 'added', text: 'Appareils : démarrage automatique de l’agent réglable depuis sa popup' },
            { kind: 'added', text: 'Administration : page Services externes, avec l’état de chaque dépendance' },
            {
                kind: 'improved',
                text: 'CloudSync : progression des points de restauration, un point par jour gardé 30 jours par défaut'
            },
            {
                kind: 'improved',
                text: 'Rendez-vous : ligne de l’heure présente, et survol qui relie les heures à leurs rendez-vous'
            }
        ]
    },
    {
        version: '0.23.1',
        date: '2026-10-05',
        changes: [
            {
                kind: 'fixed',
                text: 'CloudSync : un dossier simplement lu sur l’appareil ne relance plus la synchronisation en boucle'
            },
            {
                kind: 'improved',
                text: 'CloudSync : le serveur tient mieux la charge quand de nombreux partages s’analysent en même temps'
            }
        ]
    },
    {
        version: '0.23.0',
        date: '2026-10-05',
        changes: [
            {
                kind: 'added',
                text: 'Git : plusieurs dépôts ajoutés d’un coup, et le propriétaire choisi parmi les comptes du jeton'
            },
            {
                kind: 'added',
                text: 'CloudSync : une ligne par fichier en erreur dans le Journal, à réessayer, exclure ou ignorer, et pourcentage de synchronisation sur les widgets'
            },
            {
                kind: 'improved',
                text: 'Accueil : transition animée vers l’organisation, le bouton d’organisation valide l’édition, et Maj+clic rouvre une vue à neuf'
            },
            {
                kind: 'improved',
                text: 'Barre du haut : les widgets des modules ouvrent leur fonctionnalité, leur popup s’anime depuis le widget, et les modèles d’accueil posent aussi leurs widgets'
            },
            {
                kind: 'improved',
                text: 'Journaux : une panne due à un réglage de l’utilisateur (domaine, webhook, boîte mail, dépôt) sort des avertissements de l’instance'
            },
            {
                kind: 'improved',
                text: 'Offres : plus de rendez-vous, de devis et de factures par mois, plus de bases pour Pro ; stockage hébergé et taille des conversions revus à la baisse'
            },
            { kind: 'improved', text: 'Hébergement : une offre sans stockage dit que l’hébergement est réservé à Pro' },
            { kind: 'fixed', text: 'Le bouton Annuler au pied d’une fenêtre la ferme bien' },
            {
                kind: 'fixed',
                text: 'Mail : compteurs de non-lus à jour à la lecture, et le Serveur mail ne mêle plus les compteurs de deux dossiers en IMAP'
            },
            {
                kind: 'fixed',
                text: 'Rendez-vous : une heure entamée par un rendez-vous se lit prise, sur une grille unique par type'
            },
            { kind: 'fixed', text: 'Icônes d’avertissement et de copie qui s’affichaient en carré plein' },
            {
                kind: 'fixed',
                text: 'Responsive : Sur téléphone, « Terminer » reste seul dans la barre pendant l’organisation de l’accueil'
            }
        ]
    },
    {
        version: '0.22.1',
        date: '2026-10-03',
        changes: [
            {
                kind: 'added',
                text: 'Recherche des fonctionnalités : tapez une lettre sur l’accueil ou ouvrez la loupe de la barre du haut, et installez-en une d’un geste'
            }
        ]
    },
    {
        version: '0.22.0',
        date: '2026-10-03',
        changes: [
            { kind: 'added', text: 'CloudSync : partages chiffrés de bout en bout, illisibles par le serveur' },
            {
                kind: 'improved',
                text: 'CloudSync : Journal à deux niveaux, erreurs qui disent leur cause, reprise des gros fichiers sans que l’appareil passe hors ligne, état affiché juste'
            },
            {
                kind: 'fixed',
                text: 'Appareils : logs de conteneur qui ne se vident plus sous un filtre, et mises à jour Flatpak avec l’agent en service'
            }
        ]
    },
    {
        version: '0.21.7',
        date: '2026-10-02',
        changes: [
            {
                kind: 'improved',
                text: 'Appareils : chaque outil de mise à jour est coché d’office, et les outils non pilotés se replient sous « Autres »'
            },
            {
                kind: 'fixed',
                text: 'Appareils : un échec de mise à jour système dit sa raison et son code en clair'
            }
        ]
    },
    {
        version: '0.21.6',
        date: '2026-10-02',
        changes: [
            {
                kind: 'improved',
                text: 'Appareils : le tableau des mises à jour s’affiche aussitôt, chaque outil complète son compte à son rythme, et une case par outil remplace les boutons'
            }
        ]
    },
    {
        version: '0.21.5',
        date: '2026-10-01',
        changes: [
            {
                kind: 'added',
                text: 'Appareils : la fenêtre des logs prend tout l’écran, filtre ses sources par type et par état, et copie les lignes affichées'
            },
            {
                kind: 'added',
                text: 'Déploiements : le journal se colore selon ce que dit chaque ligne, se filtre, se copie, et suit un déploiement en cours'
            },
            { kind: 'improved', text: 'Un seul menu déroulant partout, avec une recherche dès que la liste s’allonge' },
            {
                kind: 'improved',
                text: 'Déploiements : le journal s’ouvre sans second appel au fournisseur, et les journaux de jobs GitHub se lisent en parallèle'
            },
            {
                kind: 'fixed',
                text: 'Appareils : une source de logs qui ne répond pas ne laisse plus la fenêtre charger sans fin'
            },
            { kind: 'fixed', text: 'Déploiements : un appareil hors ligne se revérifie à la minute' }
        ]
    },
    {
        version: '0.21.4',
        date: '2026-10-01',
        changes: [
            {
                kind: 'added',
                text: 'Notifications : une fonctionnalité qui prévient en son nom peut suivre les canaux cochés par ses éléments'
            },
            {
                kind: 'added',
                text: 'Audience : le site et la page d’état de DevEye sont mesurés, et le formulaire « Écris-moi » du site arrive dans ses retours'
            },
            {
                kind: 'improved',
                text: 'Déploiements : un seul avis par accès quand le lien se perd, qui nomme les cibles touchées'
            }
        ]
    },
    {
        version: '0.21.3',
        date: '2026-10-01',
        changes: [
            {
                kind: 'added',
                text: 'Déploiements : un avis sur vos canaux quand le lien avec une instance se perd, et quand il revient'
            },
            { kind: 'fixed', text: 'Le serveur n’empile plus les requêtes en base sous la charge' },
            {
                kind: 'fixed',
                text: 'Auto-hébergement : toutes les tables prennent la même collation, même sur un MySQL 8 neuf'
            }
        ]
    },
    {
        version: '0.21.2',
        date: '2026-10-01',
        changes: [
            {
                kind: 'added',
                text: 'Déploiements : une instance Dokploy qui n’est pas sur Internet se joint par l’agent d’un de vos appareils'
            },
            { kind: 'improved', text: 'La page se recharge d’elle-même après une mise à jour de DevEye' },
            { kind: 'improved', text: 'Les fenêtres suivent la hauteur de leur contenu sans à-coup' }
        ]
    },
    {
        version: '0.21.1',
        date: '2026-09-30',
        changes: [
            {
                kind: 'fixed',
                text: 'À propos : illustrations des fonctionnalités à leur taille, et onglets sans barre de défilement'
            }
        ]
    },
    {
        version: '0.21.0',
        date: '2026-09-29',
        changes: [
            { kind: 'added', text: 'Export de toutes vos données depuis le Profil' },
            {
                kind: 'added',
                text: 'Installation d’un appareil en une seule ligne de commande, avec des codes d’appairage réutilisables'
            },
            { kind: 'added', text: 'Icône de l’agent dans la zone de notification, qui indique son état' },
            { kind: 'added', text: 'Bases de données jointes par l’intermédiaire d’un de vos appareils' },
            { kind: 'added', text: 'Page d’état publique pour suivre la disponibilité de DevEye' },
            {
                kind: 'added',
                text: 'Nouveautés, services externes et crédits réunis dans l’À propos, ouvert par le numéro de version'
            },
            {
                kind: 'improved',
                text: 'Appareils : mises à jour système réunies dans un tableau, à approuver depuis le bandeau'
            }
        ]
    },
    {
        version: '0.20.3',
        date: '2026-09-27',
        changes: [
            { kind: 'added', text: 'Finances : connexions bancaires directes et import de relevés CSV ou OFX' },
            { kind: 'added', text: 'Uptime : pages de statut publiques, servies aussi sur votre propre domaine' },
            { kind: 'added', text: 'Projets : une page publique pour présenter le tableau d’un projet' },
            { kind: 'added', text: 'Sauvegardes : fichiers d’une machine, et destinations SFTP et WebDAV' },
            {
                kind: 'added',
                text: 'Déploiements : GitHub Actions à côté de Dokploy, et services d’une machine déployés par son agent'
            },
            {
                kind: 'added',
                text: 'Conditions acceptées à l’inscription, et suppression de votre compte par vous-même'
            }
        ]
    },
    {
        version: '0.20.1',
        date: '2026-09-24',
        changes: [
            { kind: 'added', text: 'Certificats HTTPS obtenus automatiquement pour vos domaines' },
            { kind: 'improved', text: 'Facturation : devis et factures ouverts sous le domaine de l’émetteur' },
            { kind: 'improved', text: 'Vérification d’un domaine qui explique chaque échec en clair' }
        ]
    },
    {
        version: '0.20.0',
        date: '2026-09-24',
        changes: [
            { kind: 'added', text: 'Convertisseur : fichiers, images, vidéos, devises et unités' },
            { kind: 'added', text: 'Facturation : devis et factures, acceptés en ligne par vos clients' },
            { kind: 'added', text: 'Page de maintenance quand le site ou une fonctionnalité est fermé' },
            { kind: 'improved', text: 'Projets : frise réglable, jalons colorés et colonnes réorganisables' },
            { kind: 'improved', text: 'Mail : relève plus rapide, liste des messages affichée sans attente' },
            { kind: 'improved', text: 'Réglages : fil d’Ariane, et bouton Enregistrer au pied des fenêtres' }
        ]
    },
    {
        version: '0.19.1',
        date: '2026-09-20',
        changes: [
            { kind: 'added', text: 'Connexion à une autre instance DevEye, dont les espaces s’ajoutent aux vôtres' },
            { kind: 'added', text: 'Copie d’un élément vers un autre espace' },
            { kind: 'fixed', text: 'Sécurité renforcée de l’agent' }
        ]
    },
    {
        version: '0.19.0',
        date: '2026-09-20',
        changes: [
            { kind: 'added', text: 'Inscription libre en trois étapes, validée par e-mail' },
            { kind: 'added', text: 'Serveur mail : des adresses hébergées par DevEye, ajoutées à Mail en un clic' },
            {
                kind: 'added',
                text: 'Offres avec des limites par fonctionnalité : services, appareils, dépôts, boîtes mail'
            },
            { kind: 'added', text: 'Audience : les retours des visiteurs de vos sites' },
            { kind: 'improved', text: 'Mail : ajout d’une boîte en étapes, avec le logo de chaque fournisseur' },
            { kind: 'fixed', text: 'Sécurité renforcée des comptes, des sessions et des appareils' }
        ]
    },
    {
        version: '0.18.2',
        date: '2026-09-03',
        changes: [
            { kind: 'improved', text: 'La tuile d’un appareil ouvre directement sa fiche dans Appareils' },
            { kind: 'added', text: 'Changement de pseudo' },
            { kind: 'improved', text: 'Un élément se modifie dans l’onglet Général de ses réglages' },
            { kind: 'fixed', text: 'Déplacement d’un élément vers un autre espace en quelques secondes' },
            {
                kind: 'fixed',
                text: 'Comptes rafraîchis en direct, et inscription sans passage par l’écran de connexion'
            }
        ]
    },
    {
        version: '0.18.0',
        date: '2026-09-02',
        changes: [
            {
                kind: 'added',
                text: 'Texte libre affiché à côté de votre curseur pour les autres membres, touche « / »'
            },
            { kind: 'added', text: 'Bouton de signalement pour envoyer un retour ou décrire un bug' },
            { kind: 'improved', text: 'Deux tuiles par rangée sur téléphone' },
            { kind: 'fixed', text: 'Tuiles des fonctionnalités complémentaires verrouillées comme les autres' }
        ]
    },
    {
        version: '0.17.2',
        date: '2026-09-01',
        changes: [
            { kind: 'added', text: 'Veille CVE : fil des vulnérabilités, recherche et CVE épinglées' },
            { kind: 'added', text: 'Puce « Mon IP » dans la barre du haut' },
            { kind: 'added', text: 'Déplacement d’un élément vers un autre espace' },
            { kind: 'improved', text: 'Permissions réglables élément par élément, appareils compris' },
            {
                kind: 'added',
                text: 'Appareils : conteneurs gérés depuis la fiche, et historique long terme parcourable'
            },
            { kind: 'improved', text: 'Un accueil vide propose des modèles pour démarrer' }
        ]
    },
    {
        version: '0.16.0',
        date: '2026-08-29',
        changes: [
            { kind: 'added', text: 'Finances : gestion des finances pour les particuliers et les petites entreprises' },
            { kind: 'added', text: 'Sauvegardes programmées vers un dossier, une machine ou un stockage S3' },
            {
                kind: 'added',
                text: 'Partage d’éléments entre espaces : Notes, Mail, Projets, Uptime, Déploiements et plus'
            },
            { kind: 'improved', text: 'Notifications par canaux, choisis pour chaque élément' },
            { kind: 'improved', text: 'Réglages présentés de la même façon dans toutes les fonctionnalités' },
            { kind: 'improved', text: 'Accueil : dossiers au glisser, catalogue d’ajout unique et fiche « À propos »' }
        ]
    },
    {
        version: '0.13.5',
        date: '2026-08-16',
        changes: [
            { kind: 'added', text: 'Accueil : des dossiers pour regrouper plusieurs tuiles' },
            {
                kind: 'improved',
                text: 'CloudSync : interface plus lisible, dossier cloud créé à partir d’un simple nom'
            },
            { kind: 'improved', text: 'Uptime : bande d’état sur chaque service et détail au survol' },
            { kind: 'improved', text: 'Sentinelle : un constat se marque comme réglé' },
            { kind: 'fixed', text: 'CloudSync : plus de blocage après un arrêt brutal' }
        ]
    },
    {
        version: '0.13.1',
        date: '2026-08-14',
        changes: [
            { kind: 'added', text: 'Déploiements : historique complet et journal en direct depuis Dokploy' },
            {
                kind: 'improved',
                text: 'Déploiements : applications chargées d’elles-mêmes, services surveillés en blocs'
            },
            {
                kind: 'improved',
                text: 'Projets : les onglets suivent le contenu du projet, et « + » propose l’action utile'
            }
        ]
    },
    {
        version: '0.13.0',
        date: '2026-08-13',
        changes: [
            { kind: 'added', text: 'Audience : statistiques de fréquentation de vos sites, avec entonnoirs' },
            { kind: 'added', text: 'Projets : onglet Audience et en-tête qui reste visible au défilement' },
            { kind: 'improved', text: 'Sentinelle : notifications sur ses propres canaux, écran plus ramassé' },
            { kind: 'improved', text: 'Explorateur de fichiers : chemins Windows et chemin cliquable par dossier' },
            { kind: 'fixed', text: 'Journaux d’un appareil : une lecture trop longue s’arrête et le signale' }
        ]
    },
    {
        version: '0.12.0',
        date: '2026-08-12',
        changes: [
            {
                kind: 'added',
                text: 'Sentinelle : surveillance de la sécurité des appareils, constats et ligne de base'
            },
            { kind: 'added', text: 'Monitoring : téléchargement d’un dossier entier en archive' },
            { kind: 'added', text: 'Monitoring : conteneurs parmi les sources de journaux' },
            { kind: 'improved', text: 'Profil : score de sécurité cliquable, et curseurs en direct désactivables' },
            { kind: 'fixed', text: 'Notes : annulation, flèches et sélection de nouveau fiables' }
        ]
    },
    {
        version: '0.10.5',
        date: '2026-08-11',
        changes: [
            {
                kind: 'improved',
                text: 'Mises à jour des paquets : une mise à jour en cours est visible et protégée pour tous'
            },
            { kind: 'improved', text: 'Appareils : les réglages de démarrage disent ce qu’ils ont fait' },
            { kind: 'fixed', text: 'Un appareil éteint n’apparaît plus en ligne' },
            { kind: 'fixed', text: 'Démarrage automatique de l’agent installé sans conflit' },
            { kind: 'fixed', text: 'Extinction à distance sur macOS' }
        ]
    },
    {
        version: '0.10.2',
        date: '2026-08-10',
        changes: [
            { kind: 'added', text: 'Un appareil peut être partagé entre plusieurs espaces' },
            { kind: 'improved', text: 'Monitoring : une seule durée de conservation par appareil' },
            { kind: 'improved', text: 'Mail : la synchronisation en arrière-plan garde la boîte à jour' },
            { kind: 'improved', text: 'Apparence et disposition d’un espace partagé mises à jour en direct' },
            { kind: 'fixed', text: 'Sécurité renforcée des commandes sensibles des appareils' }
        ]
    },
    {
        version: '0.10.0',
        date: '2026-08-10',
        changes: [
            { kind: 'added', text: 'Projets : tâches, sous-tâches, frise et messages pour chaque projet' },
            { kind: 'added', text: 'Bases de données : inventaire, alertes et gestion des tables' },
            { kind: 'added', text: 'Git : dépôts de l’espace, avec historique et demandes de fusion' },
            { kind: 'improved', text: 'Présence en direct jusque dans l’onglet ou la tâche ouverte par un membre' },
            { kind: 'improved', text: 'Monitoring : ordre des appareils au glisser-déposer' },
            { kind: 'improved', text: 'Cases à cocher aux couleurs du thème partout' }
        ]
    },
    {
        version: '0.9.0',
        date: '2026-08-06',
        changes: [
            { kind: 'added', text: 'Espaces partagés : invitations par lien et gestion des membres' },
            { kind: 'added', text: 'Rôles et permissions dans chaque espace' },
            { kind: 'added', text: 'Présence en direct : membres connectés et curseurs visibles' },
            { kind: 'added', text: 'Inscription sur invitation, et page Utilisateurs pour les administrateurs' },
            { kind: 'improved', text: 'Uptime, Mail, Météo et CloudSync propres à chaque espace' },
            { kind: 'fixed', text: 'Suspendre un compte coupe aussi sa session en cours' }
        ]
    },
    {
        version: '0.7.2',
        date: '2026-08-04',
        changes: [
            { kind: 'improved', text: 'Accueil : sections ajoutées à la demande' },
            { kind: 'improved', text: 'Mail et Uptime utilisables sur téléphone' },
            { kind: 'improved', text: 'Monitoring : vue des ports retravaillée' },
            { kind: 'fixed', text: 'Mail : liste des messages et boutons qui débordaient' },
            { kind: 'fixed', text: 'Un glisser-déposer involontaire pouvait figer la page' }
        ]
    },
    {
        version: '0.7.0',
        date: '2026-08-04',
        changes: [
            { kind: 'added', text: 'Mail : lecture et envoi depuis vos boîtes mail existantes' },
            { kind: 'added', text: 'Mots de passe : génération aléatoire depuis le formulaire' },
            { kind: 'added', text: 'Fenêtre « À propos » qui liste les services externes utilisés' },
            { kind: 'improved', text: 'Uptime : services réordonnés à la souris comme au doigt' }
        ]
    },
    {
        version: '0.6.7',
        date: '2026-07-31',
        changes: [
            { kind: 'improved', text: 'Uptime : ordre des services choisi par glisser-déposer' },
            { kind: 'removed', text: 'Uptime : tri automatique des services en panne, remplacé par votre ordre' },
            { kind: 'fixed', text: 'Uptime : alertes acceptées par Discord et Slack' }
        ]
    },
    {
        version: '0.6.6',
        date: '2026-07-31',
        changes: [
            { kind: 'added', text: 'Uptime : surveillance de vos services, historique et alertes en cas de panne' },
            { kind: 'added', text: 'Notes : archivage au lieu d’une suppression définitive' },
            { kind: 'improved', text: 'Notes : placement libre au glisser-déposer et couleurs du texte' },
            {
                kind: 'improved',
                text: 'Monitoring : fonctions de l’appareil réunies dans un menu, frise navigable au clavier'
            },
            { kind: 'improved', text: 'Explorateur de fichiers : affichage des fichiers cachés' },
            { kind: 'fixed', text: 'Monitoring : plus d’avalanche de relevés après une reconnexion' }
        ]
    },
    {
        version: '0.6.0',
        date: '2026-07-04',
        changes: [
            { kind: 'added', text: 'CloudSync : synchronisation chiffrée de dossiers entre vos appareils' },
            { kind: 'added', text: 'Terminal : choix de l’utilisateur par défaut et du comportement à la fermeture' },
            {
                kind: 'improved',
                text: 'Explorateur de fichiers : clic sur toute la ligne et dossier parent accessible'
            },
            { kind: 'improved', text: 'Mise à jour de l’agent sur plusieurs appareils à la fois' },
            { kind: 'fixed', text: 'Terminal : les symboles de l’invite s’affichent correctement' }
        ]
    },
    {
        version: '0.5.3',
        date: '2026-06-29',
        changes: [
            { kind: 'added', text: 'Monitoring : explorateur de fichiers avec recherche, téléchargement et envoi' },
            { kind: 'added', text: 'Monitoring : terminal distant interactif' },
            { kind: 'added', text: 'Monitoring : lecture des journaux de l’appareil, système, Docker ou fichiers' },
            { kind: 'added', text: 'Monitoring : extinction, redémarrage, mise en veille et verrouillage à distance' },
            { kind: 'fixed', text: 'Verrouillage d’un Mac à distance' }
        ]
    },
    {
        version: '0.5.2',
        date: '2026-06-28',
        changes: [
            { kind: 'added', text: 'Raccourcis Twitch : pastille en direct et ancienneté du dernier live' },
            { kind: 'improved', text: 'Redémarrage instantané de l’agent après une mise à jour' },
            { kind: 'improved', text: 'Icônes chargées dès le démarrage' },
            { kind: 'fixed', text: 'Désactiver le démarrage automatique n’arrête plus l’agent en cours' }
        ]
    },
    {
        version: '0.5.0',
        date: '2026-06-28',
        changes: [
            { kind: 'added', text: 'Accueil organisable en catégories : appareils, fonctionnalités et raccourcis' },
            { kind: 'added', text: 'Notes : titres, listes, séparateurs, mise en forme et export PDF' },
            { kind: 'added', text: 'Mise à jour automatique de l’agent, et des paquets de l’appareil' },
            { kind: 'improved', text: 'Reconnexion automatique, avec un bandeau quand la connexion est perdue' },
            {
                kind: 'improved',
                text: 'Fenêtres : Entrée valide, Échap ferme, et confirmation avant de perdre une saisie'
            }
        ]
    },
    {
        version: '0.2.5',
        date: '2026-06-22',
        changes: [
            { kind: 'added', text: 'Page Appareils pour les administrateurs, avec téléchargement de l’agent' },
            { kind: 'added', text: 'Agent disponible sur Windows' },
            { kind: 'added', text: 'Galerie d’apparence qui garde jusqu’à cinq fonds d’écran' },
            { kind: 'added', text: 'Monitoring : privilèges de l’agent, ports ouverts et détail des connexions' },
            { kind: 'improved', text: 'Compteurs des Notes et des Mots de passe visibles même verrouillés' }
        ]
    },
    {
        version: '0.2.0',
        date: '2026-06-21',
        changes: [
            { kind: 'added', text: 'Tableau de bord d’accueil avec widgets et fond d’écran personnalisable' },
            { kind: 'added', text: 'Mots de passe chiffrés, déverrouillés par votre mot de passe de compte' },
            { kind: 'added', text: 'Notes avec cases à cocher, dossiers et verrouillage par mot de passe' },
            {
                kind: 'added',
                text: 'Monitoring de vos appareils par un agent : santé, sécurité, processus et graphiques'
            },
            { kind: 'added', text: 'Météo avec ville principale et prévisions' },
            { kind: 'added', text: 'Double authentification, et journal d’activité pour les administrateurs' }
        ]
    }
];

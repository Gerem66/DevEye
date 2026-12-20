/** Une définition du glossaire : le titre de la popup et ses paragraphes. */
export interface GlossaryEntry {
    title: string;
    body: readonly string[];
}

/**
 * Le vocabulaire technique de l'interface, expliqué à quelqu'un qui débute en
 * informatique : deux ou trois phrases justes, sans autre jargon. Une entrée
 * sert partout où le terme apparaît, par `<Term id='…'>`.
 */
export const GLOSSARY = {
    passwordEncryption: {
        title: 'Chiffrement par mot de passe',
        body: [
            'Ces données sont chiffrées avec une clé tirée de votre mot de passe, que le serveur ne conserve pas. Tant que votre session est verrouillée, personne ne peut les consulter : ni l’administrateur du serveur, ni quelqu’un qui volerait la base de données.',
            'Deux contreparties. Rien ne peut travailler dessus en votre absence (pas de synchronisation ni d’alerte en arrière-plan). Et pendant que votre session est déverrouillée, le serveur les déchiffre en mémoire pour vous les afficher, puis oublie la clé.'
        ]
    },
    browserEncryption: {
        title: 'Chiffré dans votre navigateur',
        body: [
            'Ces données sont chiffrées et déchiffrées par votre navigateur, avec une clé tirée de votre mot de passe que le serveur ne reçoit jamais. Le serveur les range sans pouvoir les lire, même pendant que vous vous en servez. C’est ce qu’on appelle « zero knowledge ».',
            'Deux limites. Cela ne vaut que dans votre espace personnel, une fois le chiffrement par mot de passe activé : sans lui, et dans un espace partagé, le serveur garde une copie de la clé. Et c’est le serveur qui fournit cette page à votre navigateur : la promesse tient face à une base de données volée ou à un administrateur curieux, pas face à un serveur modifié pour vous piéger.',
            'Sans code de récupération, un mot de passe oublié rend ces données définitivement illisibles.'
        ]
    },
    endToEnd: {
        title: 'Chiffré de bout en bout',
        body: [
            'Dans un espace partagé, ces données sont chiffrées avec une clé que seuls détiennent les membres qui y ont accès. Chacun en reçoit un exemplaire chiffré pour sa clé de compte, que seul son mot de passe ouvre : le serveur range ces exemplaires sans pouvoir en ouvrir aucun.',
            'La clé passe d’un membre à l’autre : celui qui la détient la transmet aux nouveaux venus dès qu’il déverrouille sa session. Un membre dont le compte n’est pas chiffré par mot de passe ne peut pas la recevoir.',
            'Trois limites. C’est le serveur qui annonce à votre navigateur la clé de compte de chaque membre : comparez les empreintes de vive voix pour vérifier qu’il n’a pas mis la sienne à la place. Un ancien membre garde ce qu’il a déjà lu. Et si tous les membres qui détiennent la clé perdent leur mot de passe et leur code de récupération, ces données sont perdues pour tout le monde.'
        ]
    },
    deviceKey: {
        title: 'Clé de la machine',
        body: [
            'Chaque machine reliée à DevEye possède une clé qui ne la quitte jamais. Ce qui est chiffré pour elle, comme la clé d’un partage CloudSync chiffré, ne s’ouvre que là-bas.',
            'Les vingt caractères affichés ici résument cette clé. Sur la machine, la commande « deveye-agent status » affiche les mêmes à la ligne « Device key ». S’ils sont identiques, vous parlez bien à cette machine : cliquez « J’ai comparé sur la machine ». Ce navigateur s’en souviendra, et vous préviendra si la clé change.',
            'Une clé qui change est normale après une réinstallation de l’agent. Sans cela, quelqu’un peut se faire passer pour la machine : comparez avant de lui confier quoi que ce soit.'
        ]
    },
    accountKey: {
        title: 'Clé de compte',
        body: [
            'Un compte qui a activé le chiffrement par mot de passe possède une paire de clés. La moitié privée est chiffrée dans son navigateur par une clé tirée de son mot de passe : le serveur la range sans pouvoir l’ouvrir. La moitié publique est remise aux membres de ses espaces partagés : elle sert à chiffrer pour ce compte ce que lui seul saura ouvrir.',
            'Les vingt caractères affichés résument cette clé. Chacun lit les siens dans « Sécurité », et ceux des autres sous leur nom dans les réglages d’un espace partagé. Comparez-les de vive voix, ou par un autre moyen que DevEye : s’ils sont identiques des deux côtés, la clé est bien celle de la personne, et pas une clé que le serveur aurait mise à sa place.',
            'Elle reste la même quand le mot de passe ou le code de récupération change. Elle change si le chiffrement par mot de passe est désactivé puis réactivé, ou si le compte est retrouvé avec un code de récupération qui ne la couvrait pas.'
        ]
    },
    deviceChannel: {
        title: 'Chiffré jusqu’à la machine',
        body: [
            'Ce qui s’échange ici avec la machine est chiffré dans votre navigateur et n’est déchiffré que sur la machine, et inversement. Le serveur DevEye fait passer ces messages sans pouvoir les lire ni les modifier.',
            'Il voit encore qu’une session est ouverte, sur quelle machine et sous quel compte, ainsi que le rythme et le volume de ce qui passe.',
            'La garantie repose sur la clé de la machine. Tant qu’elle n’a pas été comparée avec celle que la machine affiche (« Fonctions », « Agent », ligne « Clé de la machine »), un serveur malveillant pourrait présenter la sienne et se placer au milieu.'
        ]
    },
    encryption: {
        title: 'Chiffrement',
        body: [
            'Chiffrer une donnée, c’est la brouiller avec une clé secrète : sans cette clé, elle est illisible, même pour qui met la main sur le fichier ou la base de données.',
            'Ce qui compte ensuite, c’est de savoir qui détient la clé : le serveur (pratique, il peut travailler seul) ou vous, par votre mot de passe (plus sûr, mais rien ne se fait sans vous).'
        ]
    },
    twoFactor: {
        title: 'Double authentification (2FA)',
        body: [
            'Une seconde preuve demandée à la connexion, en plus du mot de passe : ici, un code à six chiffres que génère une application sur votre téléphone, et qui change toutes les trente secondes.',
            'Quelqu’un qui découvre votre mot de passe ne peut donc pas se connecter sans avoir aussi votre téléphone.'
        ]
    },
    webhook: {
        title: 'Webhook',
        body: [
            'Une adresse web fournie par un autre service (Discord, Slack, un outil maison…) sur laquelle DevEye envoie un message dès qu’un événement se produit.',
            'C’est la manière habituelle de faire parler deux services entre eux sans que personne n’ait à aller vérifier : l’information arrive d’elle-même.'
        ]
    },
    imap: {
        title: 'IMAP',
        body: [
            'Le protocole standard pour lire une boîte mail à distance : les messages restent chez votre fournisseur, et DevEye les consulte comme le ferait n’importe quelle application de messagerie.',
            'Votre fournisseur indique l’adresse et le port de son serveur IMAP dans son aide, souvent sous « configuration d’un client mail ».'
        ]
    },
    smtp: {
        title: 'SMTP',
        body: [
            'Le protocole standard pour envoyer un e-mail : quand vous écrivez un message, il est remis au serveur SMTP de votre fournisseur, qui l’achemine jusqu’au destinataire.',
            'C’est le pendant de l’IMAP, qui sert à la réception. Ses réglages se trouvent au même endroit dans l’aide de votre fournisseur.'
        ]
    },
    proxy: {
        title: 'Proxy',
        body: [
            'Un serveur intermédiaire par lequel passe une connexion. Le service contacté voit l’adresse du proxy, pas celle du serveur DevEye.',
            'Utile quand un réseau impose de passer par lui pour sortir, ou pour ne pas exposer l’adresse du serveur. Dans le doute, laissez-le désactivé.'
        ]
    }
} as const satisfies Record<string, GlossaryEntry>;

export type GlossaryTermId = keyof typeof GLOSSARY;

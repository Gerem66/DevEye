import { LIVE_CHANGED_EVENT, liveChangedPushSchema, type LiveTopic } from '@deveye/types';
import { useCallback, useSyncExternalStore } from 'react';

import { ws } from '@/api/ws';

/**
 * Bus d'invalidation : « cette donnée a changé, re-sollicitez ». Deux sources, un
 * seul mécanisme : localement, une feature qui vient d'écrire appelle
 * `invalidate(key)` sans attendre l'aller-retour ; à distance, le serveur diffuse
 * `live.changed` après toute commande déclarant `mutates` et après une écriture
 * d'une tâche de fond.
 *
 * Les clés sont listées explicitement pour que l'ensemble des ressources
 * invalidables reste visible et sans faute de frappe. Par convention, une clé est
 * la commande WS dont elle met en cache le résultat.
 */
export type ResourceKey =
    /** Les canaux d'alerte, une seule clé pour toutes les fonctionnalités. */
    | 'notify.channelList'
    | 'notify.routeGet'
    /** Les bandeaux de notifications fermés par le compte : l'état d'une page, et leur nombre au Profil. */
    | 'notify.noticeGet'
    | 'notify.noticeCount'
    /** Les domaines d'une fonctionnalité, une seule clé pour toutes. */
    | 'domain.list'
    | 'notes.count'
    | 'notes.list'
    | 'password.count'
    | 'password.list'
    | 'cloudSync.listShares'
    | 'cloudSync.planUsage'
    | 'cloudSync.settings'
    | 'mail.accountCount'
    | 'mail.accountList'
    | 'mail.getSettings'
    | 'mail.folderList'
    /** La tête de liste du dossier ouvert : fusionnée, jamais rechargée en entier. */
    | 'mail.messageList'
    | 'mail.ruleList'
    | 'uptime.count'
    | 'uptime.list'
    | 'uptime.pageList'
    | 'devices.list'
    | 'sentinel.count'
    | 'sentinel.overview'
    | 'sentinel.findings'
    | 'sentinel.baseline'
    | 'weather.list'
    | 'weather.keyList'
    | 'cve.news'
    | 'cve.favorites'
    | 'cve.keyList'
    | 'cve.exposurePrefs'
    | 'cve.exposure'
    | 'cve.exposureCount'
    | 'cve.inventory'
    | 'mailserver.count'
    | 'mailserver.list'
    | 'mailserver.get'
    | 'mailserver.appPasswordList'
    | 'mailserver.activity'
    | 'mailserver.queueList'
    | 'mailserver.serverStatus'
    | 'convert.list'
    | 'convert.capabilities'
    | 'convert.rates'
    | 'convert.settings'
    | 'pdf.signatures'
    | 'pdf.signatureCount'
    | 'pdf.prefs'
    | 'workspace.roleList'
    /** L'état de l'espace actif tel que `workspace.activate` le rend : droits, apparence, disposition. */
    | 'workspace.activate'
    /** Ce qui ne vit que dans le bundle de session (nom, logo, membres) : déclenche un `/me`, plus lourd. */
    | 'workspace.session'
    /** Les invitations en attente de l'espace, vues par qui gère ses membres. */
    | 'workspace.invitations'
    /** Les invitations reçues par le compte, dans le menu des espaces. */
    | 'user.invitations'
    /** Les clés publiques des membres de l'espace : une paire qui naît ou qui part s'annonce par compte. */
    | 'identity.members'
    /** Les clés que les membres de l'espace se transmettent : ce que l'onglet en tient, et l'état d'une fonctionnalité dans ses réglages. */
    | 'memberKeys.mine'
    | 'memberKeys.status'
    /** La page Utilisateurs : les comptes du site. */
    | 'admin.userList'
    | 'admin.maintenanceGet'
    /** Ce qui attend un modérateur ou un administrateur : les badges du menu et de la popup d'administration. */
    | 'admin.pending'
    /** Les chiffres globaux d'une fonctionnalité, gardés quelques minutes par le serveur. */
    | 'admin.featureStats'
    /** La page Tests et débogage : l'essai en cours et le suivi d'usage, partagés entre administrateurs. */
    | 'debug.overview'
    | 'debug.tracking'
    /** L'offre du compte, dite par le module qui en tient une. */
    | 'user.plan'
    /** Le chiffrement par mot de passe du compte, que son magasin relit. */
    | 'secrecy.status'
    | 'projects.count'
    | 'projects.list'
    | 'projects.board'
    | 'projects.myTasks'
    | 'projects.messages'
    | 'projects.publication'
    | 'git.count'
    | 'git.list'
    | 'git.repo'
    | 'deploy.count'
    | 'deploy.list'
    | 'deploy.detail'
    | 'finance.summary'
    | 'finance.accountList'
    | 'finance.transactionList'
    | 'finance.recurringList'
    | 'finance.overview'
    | 'finance.statementList'
    | 'finance.ruleList'
    | 'finance.connectionList'
    | 'database.count'
    | 'database.list'
    | 'database.detail'
    | 'backup.count'
    | 'backup.destinationList'
    | 'backup.jobList'
    | 'backup.detail'
    | 'backup.runs'
    | 'audience.count'
    | 'audience.list'
    | 'audience.detail'
    /** Les chiffres, séparés de la fiche : ils bougent à chaque minute d'ingestion. */
    | 'audience.stats'
    /** Les retours reçus : un formulaire, son tableau et ses résultats. */
    | 'audience.forms'
    | 'invoicing.count'
    | 'invoicing.dashboard'
    | 'invoicing.docList'
    | 'invoicing.doc'
    | 'invoicing.clientList'
    | 'invoicing.config'
    | 'shortlinks.count'
    | 'shortlinks.list'
    | 'shortlinks.get'
    /** Les chiffres des liens, relus au plus une fois par minute quand des visites arrivent. */
    | 'shortlinks.stats'
    /** Les signalements, lus par l'administration du service. */
    | 'shortlinks.reports'
    | 'whiteboard.count'
    | 'whiteboard.list'
    | 'appstores.count'
    | 'appstores.list'
    | 'appstores.detail'
    /** Les chiffres d'une app, relus à chaque passage du service qui a relevé du neuf. */
    | 'appstores.stats'
    /** Gardés à part : seule la permission Revenus les ouvre. */
    | 'appstores.revenue'
    | 'appstores.reviews'
    | 'appstores.sources'
    /** Les clés d'un module externe (`<id>.<nom>`), déclarées par son manifest. */
    | ExternalResourceKey;

export type ExternalResourceKey = `x-${string}.${string}`;

/**
 * Ce qu'un sujet du serveur invalide chez nous, pour les sujets du socle. Le
 * serveur raisonne par feature, le client par commande : un sujet sans entrée
 * n'invalide rien, une nouvelle vue en cache doit s'y inscrire. Les sujets des
 * modules passent par la glue générée (`registerFeatureResources`,
 * `registerCrossTopicKeys`).
 */
const TOPIC_KEYS: Partial<Record<LiveTopic, ResourceKey[]>> = {
    notify: ['notify.channelList', 'notify.routeGet'],
    domain: ['domain.list'],
    /*
     * Un rôle modifié ou un membre retiré change les droits de chacun, y compris
     * ceux de qui ne regardait pas la page Espace : d'où `workspace.session`, dont
     * le `/me` rapatrie droits, apparence et disposition en plus des membres. Le
     * sujet `workspace` n'exige aucun droit de feature, donc la trame atteint
     * celui à qui on vient de tout retirer.
     */
    workspace: [
        'workspace.roleList',
        'workspace.session',
        'workspace.invitations',
        'user.invitations',
        'identity.members',
        'memberKeys.mine',
        'memberKeys.status'
    ],
    /* L'accueil ou l'apparence de l'espace : `workspace.activate` seule, sans recharger la session. */
    home: ['workspace.activate'],
    /* Réglages de compte, diffusés dans l'espace personnel de leur auteur. L'offre
       se relit (un module la change depuis un service, sans commande), et les
       bandeaux masqués, poussés à toutes les connexions du compte. Le chiffrement
       par mot de passe aussi : un autre onglet l'allume, l'éteint ou règle son délai. */
    account: ['user.plan', 'notify.noticeGet', 'notify.noticeCount', 'secrecy.status'],
    /* Un compte a changé, ou un réglage d'administration : reçu par compte, jamais en salle. */
    admin: ['admin.userList', 'admin.maintenanceGet', 'debug.overview', 'debug.tracking'],
    /* Poussé compte par compte aux modérateurs et aux administrateurs : l'espace de la trame n'y change rien. */
    pending: ['admin.pending']
};

/**
 * Anti-rebond de la réception. Doit rester strictement supérieur au plancher du
 * serveur (200 ms, voir `src/live/hub.ts`) : une écriture dont la trame a été
 * étouffée là-bas doit quand même être vue par la re-sollicitation déjà
 * programmée, sans quoi elle serait perdue.
 */
const REMOTE_DEBOUNCE_MS = 250;

const versions = new Map<ResourceKey, number>();
const listeners = new Map<ResourceKey, Set<() => void>>();

/** Bump one or more resources, re-fetching every view that reads them. */
export function invalidate(...keys: ResourceKey[]): void {
    for (const key of keys) {
        versions.set(key, (versions.get(key) ?? 0) + 1);
        listeners.get(key)?.forEach((fn) => fn());
    }
}

/** Version impérative de {@link useResourceVersion}, pour les stores singletons hors composant. */
export function onResourceChange(key: ResourceKey, fn: () => void): () => void {
    ensureWired();
    let set = listeners.get(key);
    if (!set) listeners.set(key, (set = new Set()));
    set.add(fn);
    return () => {
        set.delete(fn);
        if (set.size === 0) listeners.delete(key);
    };
}

/**
 * A value that changes whenever `invalidate(key)` is called. Thread it through
 * a fetch effect's dependencies to re-run the fetch on invalidation.
 */
export function useResourceVersion(key: ResourceKey): number {
    const subscribe = useCallback(
        (notify: () => void) => {
            ensureWired();
            let set = listeners.get(key);
            if (!set) listeners.set(key, (set = new Set()));
            set.add(notify);
            return () => {
                set.delete(notify);
                if (set.size === 0) listeners.delete(key);
            };
        },
        [key]
    );
    return useSyncExternalStore(subscribe, () => versions.get(key) ?? 0);
}

// ------------------------------------------------------------------ distant

let wired = false;
let pending = new Set<ResourceKey>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;

/** Ce que le sujet d'un module externe invalide, enregistré par la glue générée. */
const EXTERNAL_TOPIC_KEYS = new Map<string, ResourceKey[]>();

/**
 * Les invalidations croisées déclarées par les modules (`alsoInvalidatedBy`) : le
 * sujet d'une autre feature ravive des clés du module, les partages CloudSync
 * portant par exemple le nom de leurs appareils.
 */
const CROSS_TOPIC_KEYS = new Map<string, ResourceKey[]>();

/** Déclare des invalidations croisées. Réservé à l'enregistrement des modules. */
export function registerCrossTopicKeys(topic: string, keys: readonly ResourceKey[]): void {
    CROSS_TOPIC_KEYS.set(topic, [...(CROSS_TOPIC_KEYS.get(topic) ?? []), ...keys]);
}

/**
 * Déclare les ressources d'un module : son sujet live (= son id) ou l'un de ses
 * sujets secondaires (`manifest.topics`) invalide les clés listées. L'équivalent
 * d'une entrée dans `TOPIC_KEYS`, réservé à la glue générée.
 */
export function registerFeatureResources(topic: string, invalidatedByTopic: readonly ResourceKey[]): void {
    EXTERNAL_TOPIC_KEYS.set(topic, [...invalidatedByTopic]);
}

function keysOfTopic(topic: string): ResourceKey[] {
    return [
        ...(TOPIC_KEYS[topic as LiveTopic] ?? []),
        ...(EXTERNAL_TOPIC_KEYS.get(topic) ?? []),
        ...(CROSS_TOPIC_KEYS.get(topic) ?? [])
    ];
}

/**
 * Tout ce qu'un sujet ravive, chez l'auteur de l'écriture : le hub ne lui
 * renvoie pas sa propre trame, et un `invalidate` de la seule clé native
 * manquerait les clés que des modules y ont accrochées (`alsoInvalidatedBy`).
 */
export function invalidateTopic(topic: LiveTopic): void {
    invalidate(...keysOfTopic(topic));
}

/** Branché à la première lecture : sans abonné, il n'y a rien à invalider. */
export function ensureWired(): void {
    if (wired) return;
    wired = true;

    ws.onMessage((msg) => {
        if (msg.command !== LIVE_CHANGED_EVENT || !msg.payload.ok) return;
        const push = liveChangedPushSchema.safeParse(msg.payload.data);
        if (!push.success) return;

        for (const topic of push.data.topics) {
            for (const key of keysOfTopic(topic)) pending.add(key);
        }
        if (pending.size === 0) return;

        // Une rafale d'écritures, tel un réordonnancement, ne doit produire qu'une
        // seule re-sollicitation.
        if (flushTimer) return;
        flushTimer = setTimeout(() => {
            flushTimer = null;
            const keys = [...pending];
            pending = new Set();
            invalidate(...keys);
        }, REMOTE_DEBOUNCE_MS);
    });
}

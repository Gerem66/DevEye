/**
 * `deveye-sdk-client` : la seule surface d'import du code client d'un module. Ce
 * qui n'y figure pas est interne, donc libre de bouger. Résolu par alias (vite +
 * tsconfig) dans l'app ; pour le typecheck autonome du repo d'un module, le
 * template en porte une déclaration basée sur `@deveye/types/sdk/client`.
 */
import { useEffect, useRef, type ChangeEvent } from 'react';

import { ws, type SendOptions } from '@/api/ws';
import { cryptoProvider } from '@/crypto/provider';
import { clientCiphers, rereadOnStaleKey, withClientKey as withClientKeyOf } from '@/keys/ciphers';
import { useClientKey as useClientKeyOf } from '@/keys/useClientKey';
import { useLiveSegment } from '@/live/useLiveSegment';
import { startTeleport, type LiveSegmentKind } from '@/stores/live';
import { putHandedFile } from '@/stores/handoff';
import { getActiveWorkspaceId, useActiveWorkspace, useWorkspacesHere } from '@/stores/workspace';
import type { MinimalUser, Workspace } from '@deveye/types';

import { connectionTo } from './remoteTargets';

export type { LiveSegmentKind };
/** The change event of a text input, for handlers typed by hand. */
export type InputChange = ChangeEvent<HTMLInputElement>;
import type { FeatureManifest, ManifestCommand } from '@deveye/types/sdk';
import type { ClientCipher, ClientKeyStatus } from '@deveye/types/sdk/client';
import { newItemKey as newItemKeyOf, openItemKey as openItemKeyOf, type ItemCipher } from '@deveye/types/crypto';
import type { z, ZodType } from 'zod';

// ── Le kit d'interface ─────────────────────────────────────────────────────
// Imports directs, jamais le baril `@/Components` : il tire TopNavbar, puis la
// présence, puis le catalogue, qui s'évaluerait alors pendant le chargement de
// la glue des modules, avant leur enregistrement.
export { default as Button } from '@/Components/Button';
export { default as Checkbox } from '@/Components/Checkbox';
export { default as ChoiceCards } from '@/Components/ChoiceCards';
export { default as CountBadge } from '@/Components/CountBadge';
export type { CountBadgeProps } from '@/Components/CountBadge';
export { ConfirmDialog } from '@/Components/ConfirmDialog';
export type { ConfirmRequest } from '@/Components/ConfirmDialog';
export { default as SegmentedControl } from '@/Components/SegmentedControl';
export { default as NumberInput } from '@/Components/NumberInput';
export { default as SearchSelect } from '@/Components/SearchSelect';
export type { SearchSelectFilter, SearchSelectOption } from '@/Components/SearchSelect';
/** Le voile d'une relecture, et le journal brut lisible (couleurs, filtre, copie). */
export { default as LoadingVeil } from '@/Components/LoadingVeil';
export type { LoadingVeilProps } from '@/Components/LoadingVeil';
export { ProgressBar } from '@/Components/ProgressBar';
export type { ProgressBarProps } from '@/Components/ProgressBar';
/**
 * Les opérations longues : `runTask` les lance derrière un dialogue réductible,
 * `useTaskRunner` quand l'écran dessine l'attente lui-même, la zone de la barre
 * les suit, `useTasks` dit à un écran ce qui tourne chez lui, et `TaskProgress`
 * y dessine l'avancement en place.
 */
export { runTask, useTaskRunner, useTasks } from './tasks';
export type { TaskOptions } from './tasks';
export { TaskError } from '@/stores/tasks';
export type { Task, TaskContext } from '@/stores/tasks';
export { TaskProgress } from '@/Components/TaskDialog/TaskProgress';
export type { TaskProgressProps } from '@/Components/TaskDialog/TaskProgress';
export { default as LogOutput } from '@/Components/LogOutput';
export type { LogOutputProps } from '@/Components/LogOutput';
/** Copier une valeur, confirmé deux secondes par l'icône. */
export { default as ActionMenu } from '@/Components/ActionMenu';
export type { ActionMenuItem, ActionMenuProps } from '@/Components/ActionMenu';
export { default as CopyButton } from '@/Components/CopyButton';
export type { CopyButtonProps } from '@/Components/CopyButton';
/** Un bloc qui se déplie et se replie avec l'état qui lui donne un sens. */
export { default as Reveal } from '@/Components/Reveal';
export { default as Slider } from '@/Components/Slider';
export { StatusBadge } from '@/Components/StatusBadge';
export { default as Switch } from '@/Components/Switch';
export { default as TextInput } from '@/Components/TextInput';
export { default as TextArea } from '@/Components/TextArea';
export { Dialog, DialogCancelButton, useDialogClose, useDialogSubmit, useDismissLayer } from '@/Components/Dialog';
// La couche impérative au-dessus de Dialog (OpenPopup, promesse résolue par
// ClosePopup), et l'explicatif « i » commun.
export { default as Popup, ClosePopup, OpenPopup } from '@/Components/Popup';
export { openInfo } from '@/Components/InfoPopup';
// Un terme technique dans une phrase, qui ouvre sa définition du glossaire.
export { default as Term } from '@/Components/Term';
export type { GlossaryTermId } from '@/Components/Term';
export { FeatureSettingsButton } from '@/Components/FeatureSettings';
export { flashSettings } from '@/Components/FeatureSettings/flash';
// La liste des fournisseurs d'une feature et la clé qu'ils demandent : l'état et
// le geste sur la même rangée, la saisie dans un dialogue.
export { ProviderKeys } from '@/Components/FeatureSettings/sections/ProviderKeys';
export type { ProviderKeyRow } from '@/Components/FeatureSettings/sections/ProviderKeys';
export { DeviceFolderPicker } from '@/Components/DeviceFolderPicker';
export { DeviceFolderField } from '@/Components/DeviceFolderField';
/** Le choix d'un appareil par lequel joindre un service (`relayDeviceOptions` côté serveur). */
export { DeviceRelayField, useDeviceRelayOptions } from '@/Components/DeviceRelayField';
// La clé d'une machine : son empreinte à comparer, et la clé pour laquelle
// sceller, refusée tant qu'un changement n'a pas été confirmé.
export { default as DeviceKeyCheck } from '@/Components/DeviceKeyCheck';
export { default as DeviceChannelNote } from '@/Components/DeviceChannelNote';
export { trustedDeviceKey, useDeviceKey } from '@/agentChannel/deviceKey';
export type { DeviceKeyView } from '@/agentChannel/deviceKey';
// Un canal chiffré vers l'agent d'une machine : ce qui y passe, le serveur le
// relaie sans pouvoir le lire.
export { openAgentChannel } from '@/agentChannel/open';
export type { AgentChannel, AgentChannelRequest } from '@/agentChannel/open';
// Les fichiers d'une machine par un tel canal : lister, analyser, chercher,
// télécharger, envoyer.
export { deviceFiles } from '@/agentChannel/deviceFiles';
export type { TransferOptions } from '@/agentChannel/deviceFiles';
// Les journaux d'une machine par un tel canal : ses sources, et une requête.
export { deviceLogs } from '@/agentChannel/deviceLogs';
export type { LogReadOptions } from '@/agentChannel/deviceLogs';
export { PathExclusionsEditor } from '@/Components/PathExclusionsEditor';
export type { PathExclusionFound, PathExclusionItem } from '@/Components/PathExclusionsEditor';
/**
 * Les appareils de l'espace actif, tels que le module Appareils les offre à l'app
 * (`DEVICES_CLIENT_PROVIDER`). Vide, chargée et sans erreur quand le module n'est
 * pas installé.
 */
export { useDevices } from '@/devicesProvider';
// Le comptage des abonnements aux métriques vivantes (le hub abonne par socket,
// le client n'en a qu'une : deux consommateurs du même appareil ne doivent pas se
// désabonner l'un l'autre) et les chemins d'un appareil.
export { acquireMetrics } from '@/stores/metricsSubscription';
export { isWinPath, joinPath } from '@/devicePath';
export { safeHref } from '@/safeHref';
// `crypto.randomUUID` n'existe qu'en contexte sécurisé : un module qui s'en
// sert directement casse sur une instance servie en clair.
export { randomUuid } from '@/randomUuid';
// Même raison pour `navigator.clipboard`, absent hors contexte sécurisé : le
// helper porte le repli, et dit si la copie a pris.
export { copyText } from '@/copyText';
/**
 * La version de DevEye dont cette interface est bâtie (package.json racine,
 * injectée au build) : ce à quoi un module compare la version qu'un agent
 * rapporte, pour offrir une mise à jour.
 */
export const APP_VERSION: string = __APP_VERSION__;
/**
 * Les deux gestes HTTP qu'un module peut avoir à faire, la socket ne portant pas
 * de binaire : un GET validé sur une route de l'app (le cookie de session voyage,
 * un jeton périmé est renouvelé et l'appel rejoué une fois), et le renouvellement
 * explicite du cookie d'accès avant un `fetch` brut qui échappe au client.
 */
export { get as httpGet, httpFetch } from '@/api/http';
/** Le refus d'un droit dans un panneau : une seule silhouette pour toutes les
 *  fonctionnalités, cadenas compris. */
export { default as ReadOnlyNotice } from '@/Components/FeatureSettings/ReadOnlyNotice';
/** La phrase d'un identifiant que le serveur relit seul, à poser dans l'aide de son champ. */
export { default as ServerHeldNote } from '@/Components/ServerHeldNote';
/** Là où l'écran montre ce que le navigateur chiffre : la phrase qui conseille le https, sur une page servie en http. */
export { default as PlainHttpNotice } from '@/Components/PlainHttpNotice';
/** Autour de la vue d'une fonctionnalité qui se chiffre de bout en bout : ce qui manque quand la clé n'est pas là. */
export { default as ClientKeyGate } from '@/Components/ClientKeyGate';
/** La phrase qui dit qui peut lire ce que le navigateur chiffre ici. */
export { default as ClientProtectionNote } from '@/Components/ClientProtectionNote';
export { ClientKeyUnavailableError } from '@/keys/cipher';
export { default as SecurityTierChoice } from '@/Components/SecurityTierChoice';
export type { SecurityTier, SecurityTierChoiceProps } from '@/Components/SecurityTierChoice';
/** Le bandeau de ce qui ne prévient personne, et le bouton vers son onglet Notifications. */
export { default as NotificationsNotice } from '@/Components/FeatureSettings/NotificationsNotice';
/** Le bandeau d'un refus : la phrase, les gestes de réparation passés en
 *  enfants, et le signalement quand l'erreur n'est pas de celles qui se
 *  réparent seules. */
export { default as ErrorNote, type ErrorNoteInput, type ErrorNoteProps } from '@/Components/ErrorNote';
/** Ouvrir le formulaire de signalement, amorcé par ce qui a échoué. */
export { requestOpenReport as openReport } from '@/stores/reportRequest';
/** Les classes de rangées canoniques des écrans de réglages (channelRow, etc.). */
export { default as SaveButton } from '@/Components/FeatureSettings/SaveButton';
export { default as settingsStyles } from '@/Components/FeatureSettings/FeatureSettings.module.css';
/** La carte de comptage de l'accueil, et le compte qui la nourrit. */
export { CountWidget, useWorkspaceCount, type CountState } from '@/Components/CountWidget';
/** Le glisser-déposer de réordonnancement, le seul geste de l'app pour ça. */
export { useDragReorder } from '@/dragReorder';
/** Les fichiers qui montent : choix, dépôt de dossiers entiers, envoi avec progression. */
export { Dropzone, useFileDrop } from '@/Components/Dropzone';
export {
    filesOfDrop,
    pickFiles,
    saveFrom,
    uploadFile,
    UploadError,
    type PickedFile,
    type UploadHandle
} from '@/upload';
/** La jauge d'un quota dans l'en-tête d'une fonctionnalité. */
export { UsageMeter } from '@/Components/UsageMeter';
/** Le bandeau du haut d'une vue, collé pendant qu'on fait défiler son contenu. */
export { StickyHeader } from '@/Components/StickyHeader';
export type { StickyHeaderProps } from '@/Components/StickyHeader';

// ── Les données ────────────────────────────────────────────────────────────
export { humanizeError } from '@/api/humanizeError';
export { errorNote, useResource } from '@/api/useResource';
/** L'offre du compte, et l'ouverture d'une vue de compte (`manifest.accountEntry`). */
export { useAccountPlan, usePlanPauses } from '@/stores/accountPlan';
/** Un élément que l'offre tient en pause : sa pastille, et le bandeau de sa liste. */
export { PlanPausedBadge, PlanPausedNotice } from '@/Components/PlanPause';
/** L'allure d'une page publique qu'un module sert : thème et accent. */
export { PageLookFields } from '@/Components/PageLook';
export { openAccountView } from '@/stores/accountView';
export { openProOffer } from '@/stores/quotaPrompt';
/** L'erreur d'une commande refusée : son code, son message, ses détails de validation. */
export { WsError } from '@/api/ws';
export type { SendOptions } from '@/api/ws';
export { isSocketOpen, onServerEvent, onSocketOpen } from './events';
export { formatBytesFr } from '@/format';
export { invalidate, onResourceChange, useResourceVersion, type ExternalResourceKey } from '@/stores/invalidation';
export { useSubView } from '@/telemetry/useView';

// ── Le live ────────────────────────────────────────────────────────────────
export { useLiveSegment } from '@/live/useLiveSegment';
export { useLiveOutline, useLiveOutlines } from '@/live/useLiveOutline';
export type { LiveOutlineProps } from '@/live/useLiveOutline';
export { useTypers, useTypingSignal } from '@/live/useTyping';

// ── Les droits et l'espace ─────────────────────────────────────────────────
export { useActiveWorkspace, useWorkspacePermissions } from '@/stores/workspace';
export { useDomains } from './useDomains';
export { useFeatureLifecycle } from '@/Features/useFeatureLifecycle';
/**
 * Demander un cadre plus large à la popup de feature tant que le composant
 * appelant est monté (`null` = rien demander).
 */
export { useRequestPopupWidth } from '@/stores/popupWidth';
export {
    useLiveCursorsOff,
    useLiveCursorSurface,
    type LiveCursorCodec,
    type LiveCursorSurface
} from '@/live/cursorSurface';
export { onLiveCursors } from '@/stores/live';
/** La pastille d'identité d'un membre, commune à toute feature qui nomme quelqu'un. */
export { Avatar } from '@/Components/Avatar/Avatar';
/** La variable CSS d'une couleur de compte, celle dont la présence en direct peint chacun. */
export { userColorVar } from '@/Features/Profile/userColors';
/**
 * Le thème affiché, `'dark'` ou `'light'`. Ce qui lit les jetons du thème en JS
 * (un canevas, une lib tierce) s'en sert pour les relire quand il change.
 */
export { useColorScheme } from '@/stores/colorScheme';
/**
 * Le contrat client qu'un autre module offre (`FeatureClient.providers`), soit
 * l'inverse de `providers` du manifest. `undefined` quand ce module n'est pas
 * installé : dégrader, jamais supposer.
 */
export { moduleClientProvider } from '@/sdk/registry';
/** L'utilisateur connecté, `null` tant que la session n'a pas répondu. */
export { useCurrentUser } from '@/stores/currentUser';
/** Les features en préversion que ce compte ne voit pas : ni tuile, ni lien, ni ligne. */
export { useHiddenFeatures } from '@/stores/maintenance';
/** Une image choisie, ramenée à un carré en data URL bornée : l'icône d'un projet. */
export { ACCEPTED_TYPES, MAX_INPUT_BYTES, fileToSquareDataUrl } from '@/imageResize';

const NO_MEMBERS: readonly MinimalUser[] = [];

/**
 * Les membres de l'espace actif, tels que la session les liste. Vide tant qu'elle
 * n'a rien fourni, jamais `null`.
 */
export function useWorkspaceMembers(): readonly MinimalUser[] {
    return useActiveWorkspace()?.users ?? NO_MEMBERS;
}

/**
 * Les espaces de l'appelant sur l'instance active, l'actif compris : la cible
 * d'un envoi `{ workspaceId }`, dont le serveur juge les droits là-bas.
 */
export function useWorkspaces(): readonly Workspace[] {
    return useWorkspacesHere();
}

// Les instances distantes du compte et leurs espaces : les cibles de `sendTo`.
export { useRemoteTargets } from './remoteTargets';
export type { RemoteInstanceSummary, RemoteTargets, RemoteWorkspaceTarget } from './remoteTargets';

/**
 * Ouvrir une autre feature de l'espace actif, sur l'un de ses éléments quand
 * `itemId` est donné, par la téléportation de l'hôte. La garde d'accès reste
 * celle de l'hôte, et une cible disparue s'ignore après dix secondes.
 */
export function openFeature(feature: string, itemId?: number | string): void {
    const workspaceId = getActiveWorkspaceId();
    if (workspaceId === null) return;
    startTeleport(workspaceId, itemId === undefined ? [`view:${feature}`] : [`view:${feature}`, `l1:${itemId}`]);
}

/**
 * Confie un fichier à une autre fonctionnalité et l'ouvre : elle le ramasse
 * par `useHandedFile`. `purpose` dit ce qu'elle doit en faire, dans ses termes.
 */
export function handFileTo(feature: string, file: File, purpose: string | null = null): void {
    putHandedFile(feature, { file, purpose });
    openFeature(feature);
}
export { useHandedFile } from '@/stores/handoff';
export type { HandedFile } from '@/stores/handoff';

// ── Le chiffrement par mot de passe ────────────────────────────────────────
// L'état de verrou de la session, l'invite globale, et le patron « réessaie une
// fois après déverrouillage » : ce qu'exige toute feature dont une commande peut
// répondre `locked` (contrats en `'session'` côté serveur).
export {
    ensureUnlocked as ensureSecrecyUnlocked,
    touchSecrecy,
    UnlockCancelledError,
    useSecrecy,
    useSecrecyHold,
    withSecrecy
} from '@/stores/secrecy';
export type { SecrecyState } from '@/stores/secrecy';

/**
 * L'envoi typé des commandes de votre module. `ws.send` natif est typé par le
 * registre fermé de @deveye/types, que les modules n'étendent pas ; cet enrobage
 * retrouve les types depuis les `commands` du manifest, la validation d'exécution
 * restant celle du serveur. `timeoutMs` allonge l'attente d'une commande qui
 * interroge un tiers lent ; par défaut c'est le délai du socket. `onProgress`
 * reçoit l'avancement que le handler rapporte, et chaque trame relance le délai.
 */
/**
 * Où en est l'onglet avec la clé de l'étage navigateur d'un module, tenu à
 * jour. `ensure` rend le chiffre comme `featureApi(manifest).clientCipher()`.
 */
export function useClientKey(
    manifest: Pick<FeatureManifest, 'id'>,
    opts?: { scope?: 'workspace' | 'account' }
): { status: ClientKeyStatus | null; cipher: ClientCipher | null; ensure: () => Promise<ClientCipher> } {
    return useClientKeyOf(manifest.id, opts?.scope ?? 'workspace');
}

/**
 * `run` reçoit le chiffre de l'étage navigateur du module, comme
 * `clientCipher()` le rend : on y scelle et on y envoie. Quand le serveur
 * refuse une cellule parce que sa clé a été renouvelée entre-temps, l'onglet
 * relit ses clés et `run` est rappelé une fois avec le nouveau chiffre.
 */
export function withClientKey<T>(
    manifest: Pick<FeatureManifest, 'id'>,
    run: (cipher: ClientCipher) => Promise<T>,
    opts?: { scope?: 'workspace' | 'account' }
): Promise<T> {
    return withClientKeyOf(manifest.id, opts?.scope ?? 'workspace', run);
}

/**
 * Tire la clé propre à un élément du module, pour ce qui est trop gros ou
 * trop dispersé pour des colonnes déclarées. `cell` est cette clé, scellée par
 * `cipher` sous `label` : elle se range dans une colonne déclarée, et les
 * parties de l'élément se scellent avec le chiffre rendu.
 */
export async function newItemKey(cipher: ClientCipher, label: string): Promise<{ cell: string; cipher: ItemCipher }> {
    return newItemKeyOf(await cryptoProvider(), cipher, label);
}

/** Le chiffre d'un élément, depuis la cellule de sa clé. Lève quand `cipher` n'ouvre pas la cellule. */
export async function openItemKey(
    cipher: Pick<ClientCipher, 'open'>,
    label: string,
    cell: string
): Promise<ItemCipher> {
    return openItemKeyOf(await cryptoProvider(), cipher, label, cell);
}

export function featureApi<const M extends FeatureManifest>(manifest: M) {
    // Le corps de `commandsApi`, répété plutôt que délégué : passer par
    // `manifest.commands` élargirait le type au contrat générique et perdrait le
    // nom de chaque commande.
    type Commands = M['commands'][number];
    return {
        send<N extends Commands['command']>(
            name: N,
            input: z.input<Extract<Commands, { command: N }>['input'] & ZodType>,
            opts?: SendOptions
        ): Promise<z.output<Extract<Commands, { command: N }>['output'] & ZodType>> {
            return ws.send(name as never, input as never, opts).catch(rereadOnStaleKey) as never;
        },
        /**
         * L'étage navigateur de l'espace actif, ou du compte (`scope: 'account'`,
         * pour une commande `access: { scope: 'account' }`) : ce que le module
         * scelle et ouvre ici, et que le serveur ne fait que ranger. Ouvre
         * l'invite du mot de passe quand l'onglet n'a pas les clés. À demander
         * à chaque geste, sans rien garder : un compte qui redemande son mot de
         * passe à chaque action le redonne ici.
         */
        clientCipher(opts?: { scope?: 'workspace' | 'account' }): Promise<ClientCipher> {
            return clientCiphers.cipher(manifest.id, opts?.scope ?? 'workspace');
        },
        /**
         * Le même, sans jamais rien demander : `null` quand il faudrait le mot
         * de passe. Pour ce qui se relit sur le geste de quelqu'un d'autre.
         * `reread` : l'onglet relit d'abord ses clés, pour une cellule que le
         * chiffre qu'il tenait n'a pas ouverte et qu'un autre membre a pu
         * sceller sous une clé renouvelée depuis.
         */
        async peekClientCipher(opts?: {
            scope?: 'workspace' | 'account';
            reread?: boolean;
        }): Promise<ClientCipher | null> {
            if (opts?.reread) await clientCiphers.reread();
            return clientCiphers.peek(manifest.id, opts?.scope ?? 'workspace');
        },
        /**
         * La même commande, vers un espace précis d'une instance du compte :
         * `instanceId: null` pour celle-ci, sinon une instance distante où une
         * session est ouverte (`useRemoteTargets`). Le serveur visé juge les
         * droits, et l'invite du code d'application, s'il la réclame, est celle
         * de ce compte-là. `closed` sans session là-bas.
         */
        async sendTo<N extends Commands['command']>(
            target: { instanceId: number | null; workspaceId: number },
            name: N,
            input: z.input<Extract<Commands, { command: N }>['input'] & ZodType>,
            opts?: Omit<SendOptions, 'workspaceId'>
        ): Promise<z.output<Extract<Commands, { command: N }>['output'] & ZodType>> {
            const conn = await connectionTo(target.instanceId);
            return conn.send(name as never, input as never, { ...opts, workspaceId: target.workspaceId }) as never;
        },
        /**
         * Sans réponse ni délai ni trace : une position qu'on renvoie plusieurs
         * fois par seconde. Perdue en silence si la socket est fermée ou en retard.
         */
        post<N extends Commands['command']>(
            name: N,
            input: z.input<Extract<Commands, { command: N }>['input'] & ZodType>
        ): void {
            ws.post(name, input);
        }
    };
}

/**
 * L'envoi typé d'une liste de contrats quelconque : les commandes d'un manifest
 * (`featureApi`) ou celles du transport des agents. Chaque consommateur la
 * construit avec son propre import de `@deveye/types` ; le barrel ne peut pas
 * l'exporter tout fait, l'identité du type dépendant de qui résout le package.
 */
export function commandsApi<const C extends readonly ManifestCommand[]>(commands: C) {
    type Commands = C[number];
    void commands;
    return {
        send<N extends Commands['command']>(
            name: N,
            input: z.input<Extract<Commands, { command: N }>['input'] & ZodType>,
            opts?: SendOptions
        ): Promise<z.output<Extract<Commands, { command: N }>['output'] & ZodType>> {
            return ws.send(name as never, input as never, opts) as never;
        }
    };
}

/**
 * Déclare la position `kind` de la vue et consomme la téléportation qui la vise.
 *
 * `ready` doit rester faux tant que la liste n'est pas chargée : la cible n'est
 * jamais consommée à sa lecture, elle reste posée jusqu'à ce qu'un rendu prêt
 * puisse l'appliquer. `onTarget(null)` signifie « referme l'élément ».
 */
export function useLiveItemTarget(
    kind: LiveSegmentKind,
    value: string | null,
    ready: boolean,
    onTarget: (value: string | null) => void
): void {
    const target = useLiveSegment(kind, value);
    const apply = useRef(onTarget);
    apply.current = onTarget;
    useEffect(() => {
        if (!target || !ready) return;
        apply.current(target.value);
    }, [target, ready]);
}

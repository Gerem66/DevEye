import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
    Button,
    ErrorNote,
    FeatureSettingsButton,
    invalidate,
    onResourceChange,
    onServerEvent,
    onSocketOpen,
    OpenPopup,
    PlanPausedNotice,
    Reveal,
    runTask,
    TextInput,
    useLiveItemTarget,
    useLiveSegment,
    useSubView,
    withSecrecy,
    type ErrorNoteInput
} from 'deveye-sdk-client';
import type { FeatureViewProps } from '@deveye/types/sdk/client';

import AccountPanel from './AccountPanel';
import AccountPopup, { ACCOUNT_POPUP, type AccountPopupResult } from './AccountPopup';
import EmptyState from './EmptyState';
import FolderNamePopup, { FOLDER_NAME_POPUP, type FolderNameInput, type FolderNameResult } from './FolderNamePopup';
import type { FolderAction } from './FolderTree';
import { mailViewState } from './viewState';
import ComposePopup, { COMPOSE_POPUP, type ComposeInput } from './ComposePopup';
import ConfirmPopup, { MAIL_CONFIRM_POPUP } from './ConfirmPopup';
import MessageInfoPopup, { MESSAGE_INFO_POPUP } from './MessageInfoPopup';
import MessageList from './MessageList';
import MessagePopup from './MessagePopup';
import MoveToFolderPopup, {
    MOVE_TO_FOLDER_POPUP,
    type MoveToFolderInput,
    type MoveToFolderResult
} from './MoveToFolderPopup';
import RulePopup, { RULE_POPUP, type RulePopupInput, type RulePopupResult } from './RulePopup';
import RulesPopup from './RulesPopup';
import SearchToolbar from './SearchToolbar';
import { useQueryCaret } from './queryCaret';
import { ruleCounts } from './rules';
import { openSearchHelp } from './searchHelp';
import { describeAccountStatus } from './accountStatus';
import { canReconnect, providerLabel, reconnectAccount } from './oauthWindow';
import { api, errorNote, withSettingsDefaults } from './api';
import styles from './style.module.css';

import {
    MAIL_MESSAGE_PAGE_SIZE,
    MAIL_SEARCH_QUERY_MAX_LENGTH,
    MAIL_SYNC_PROGRESS_EVENT,
    mailSyncProgressSchema
} from '../contracts/domain';
import { parseMailQuery } from '../contracts/query';
import { manifest } from '../manifest';

import type {
    MailAccount,
    MailFolder,
    MailMessage,
    MailMessageCursor,
    MailMessageSummary,
    MailRule
} from '../contracts/domain';

/**
 * Partagée avec le serveur, qui réconcilie exactement cette fenêtre à chaque
 * relève : la page qu'on affiche sans défiler est celle qu'il garde honnête.
 */
const MESSAGE_PAGE_SIZE = MAIL_MESSAGE_PAGE_SIZE;
/** Envelopes pulled from IMAP in one go when the local cache runs out. */
const BACKFILL_BATCH_SIZE = 100;
/**
 * Quiet period after the last keystroke before a search goes out. Generous on
 * purpose: each search reaches the IMAP server, so a tighter value mostly buys
 * extra round trips (and, against Gmail/Outlook, throttling) rather than speed.
 */
const SEARCH_DEBOUNCE_MS = 700;
/** Le plafond de `mail.messageMoveMany` : une sélection plus large part en plusieurs envois. */
const MOVE_BATCH_SIZE = 500;
/** Results are shown in one go, with no paging, so this is also the ceiling. */
const SEARCH_RESULT_LIMIT = 200;
const ACCOUNTS_LOAD_ERROR = 'Chargement des comptes impossible.';

/** Page cursor pointing just past `message`, or null when there is no row to resume from. */
function cursorOf(message: MailMessageSummary | undefined): MailMessageCursor | null {
    return message ? { date: message.date, id: message.id } : null;
}

/**
 * Fusionne une première page fraîchement relue dans la liste déjà affichée. La
 * page 0 est la tête de liste : elle remplace ce qui était là, et tout ce qui est
 * plus ancien que sa dernière ligne est conservé intact, ce qui préserve les
 * pages déjà déroulées et la position de défilement.
 */
function mergeHead(previous: MailMessageSummary[], head: MailMessageSummary[]): MailMessageSummary[] {
    const boundary = cursorOf(head[head.length - 1]);
    // Une page courte veut dire que le cache tient tout entier dans cette tête :
    // ce que `previous` a en plus n'existe plus, il n'y a rien à conserver.
    if (boundary === null || head.length < MESSAGE_PAGE_SIZE) return head;
    return [
        ...head,
        ...previous.filter((m) => m.date < boundary.date || (m.date === boundary.date && m.id < boundary.id))
    ];
}

export default function Mail(_props: FeatureViewProps) {
    const [accounts, setAccounts] = useState<MailAccount[]>([]);
    const [accountsLoading, setAccountsLoading] = useState(true);
    const [selectedAccountId, setSelectedAccountId] = useState<number | null>(null);
    const [busyAccounts, setBusyAccounts] = useState<ReadonlySet<number>>(new Set());
    /** Une carte ou un dossier est en cours de glissé : aucune relecture ne doit les remanier dessous. */
    const draggingRef = useRef(false);
    /**
     * Les gestes d'ordre et de rangement des dossiers : `seq` les compte,
     * `pending` dit ceux dont le serveur n'a pas répondu. Une relecture partie
     * avant l'un d'eux rendrait l'arbre d'avant et déferait ce que l'écran
     * vient de poser : elle se tait, celle qui suit le geste fait foi.
     */
    const folderEditsRef = useRef({ seq: 0, pending: 0 });
    const selectedAccountIdRef = useRef<number | null>(null);
    /**
     * Boîte ouverte en pause d'offre : ce qui partirait seul vers IMAP (relève à
     * l'ouverture d'un dossier, incursion vers le passé) ne part pas ; un geste
     * explicite se heurte au refus du serveur, qui l'explique.
     */
    const selectedPausedRef = useRef(false);
    // Which of panel A's two slides is showing: its own bit of state,
    // independent of the selection (see AccountPanel), also used here to
    // widen the column while the (more space-hungry) account list shows.
    const [showAccountList, setShowAccountList] = useState(true);
    /**
     * Which of the two columns is on screen once there is only room for one.
     * Inert on desktop, where the switch itself is pure CSS
     * (`.feature[data-mobile-view]`), keeping the wide layout free of any width
     * detection.
     */
    const [mobileView, setMobileView] = useState<'panel' | 'messages'>('panel');

    const [folders, setFolders] = useState<MailFolder[]>([]);
    const [foldersLoading, setFoldersLoading] = useState(false);
    /** Les règles de tri de la boîte ouverte. */
    const [rules, setRules] = useState<MailRule[]>([]);
    const [rulesOpen, setRulesOpen] = useState(false);
    /** Ce que la liste des règles montre : ce qui range dans ce dossier, ou toute la boîte (`null`). */
    const [rulesFolderId, setRulesFolderId] = useState<number | null>(null);
    const [selectedFolderId, setSelectedFolderId] = useState<number | null>(null);
    const selectedFolderIdRef = useRef<number | null>(null);
    selectedFolderIdRef.current = selectedFolderId;
    /**
     * Jeton du dossier ouvert, incrémenté à chaque changement de sélection. Ouvrir
     * un dossier lance une suite d'allers-retours qui dure bien plus qu'un clic :
     * chaque étape se compare à ce jeton et s'arrête si elle appartient au dossier
     * précédent, ce qui empêche les messages d'atterrir dans un autre.
     */
    const folderRunRef = useRef(0);
    /** Jeton de la relève en vol, s'il y en a une (`null` sinon). */
    const syncRunRef = useRef<number | null>(null);

    const [messages, setMessages] = useState<MailMessageSummary[]>([]);
    /** Les lignes cochées pour un geste en masse ; vidées avec le dossier et avec la recherche. */
    const [checkedIds, setCheckedIds] = useState<ReadonlySet<number>>(new Set());
    const [nextCursor, setNextCursor] = useState<MailMessageCursor | null>(null);
    /** The folder has no older mail left on the server: the scroll can stop. */
    const [reachedFolderStart, setReachedFolderStart] = useState(false);
    const [messagesLoading, setMessagesLoading] = useState(false);
    /**
     * Le dernier chargement de la liste a échoué : le défilement n'en relance
     * plus aucun de lui-même, sans quoi chaque échec en déclenche aussitôt un
     * autre contre le serveur de mail. Un bouton reprend.
     */
    const [loadFailed, setLoadFailed] = useState(false);
    /**
     * Une page 0 est en vol : ce qui est à l'écran appartient encore au dossier
     * qu'on vient de quitter, puisque la liste n'est pas vidée pour éviter qu'elle
     * ne saute. Distinct de `messagesLoading`, qui couvre aussi la pagination, où
     * le contenu affiché reste juste.
     */
    const [firstPageLoading, setFirstPageLoading] = useState(false);
    // Lus par le rafraîchissement de fond, qui ne doit dépendre d'aucune closure :
    // il est appelé par un abonnement, longtemps après le rendu qui l'a créé.
    const messagesRef = useRef<MailMessageSummary[]>([]);
    messagesRef.current = messages;
    const messagesLoadingRef = useRef(false);
    messagesLoadingRef.current = messagesLoading;
    /** Une relève du dossier ouvert est en cours (bouton de rafraîchissement). */
    const [refreshing, setRefreshing] = useState(false);
    const messageColumnRef = useRef<HTMLDivElement>(null);

    /** Raw search box content. Empty = not searching; the paginated list shows instead. */
    const [search, setSearch] = useState('');
    /** Ce que la recherche dit, dans la syntaxe de `query.ts` : ses critères, et ce qui n'a pas été compris. */
    const parsedSearch = useMemo(() => parseMailQuery(search), [search]);
    const searchIssue = parsedSearch.issues[0]?.message ?? null;
    const searchCaret = useQueryCaret(search);
    /** Relance la recherche en cours, quand ce qu'elle a trouvé vient de bouger sous elle. */
    const [searchRun, setSearchRun] = useState(0);
    /** `null` while not searching, distinct from `[]`, which means "searched, found nothing". */
    const [searchResults, setSearchResults] = useState<MailMessageSummary[] | null>(null);
    const [searching, setSearching] = useState(false);
    const [searchTruncated, setSearchTruncated] = useState(false);
    /** False when the IMAP leg couldn't run: results then cover only what was synced. */
    const [searchRemote, setSearchRemote] = useState(false);

    const [messagePopupOpen, setMessagePopupOpen] = useState(false);
    /**
     * Le message ouvert, posé dès le clic et non déduit de `selectedMessage` :
     * changer de mail vide celui-ci le temps de la requête, et le chemin de
     * présence clignoterait alors, ce qu'un déplacement de salle remet à zéro
     * (curseur perdu, frappe périmée).
     */
    const [openMessageId, setOpenMessageId] = useState<number | null>(null);
    const [selectedMessage, setSelectedMessage] = useState<MailMessage | null>(null);
    const [messageLoading, setMessageLoading] = useState(false);

    const [error, setError] = useState<ErrorNoteInput | null>(null);
    const [reconnecting, setReconnecting] = useState(false);

    /**
     * Referme la fiche, d'un seul geste : le chemin de présence se lit sur
     * `openMessageId`, et un popup laissé ouvert sans lui dirait aux autres qu'on
     * est revenu au dossier tout en montrant une fiche vide.
     */
    const closeMessage = useCallback(() => {
        setMessagePopupOpen(false);
        setOpenMessageId(null);
        setSelectedMessage(null);
    }, []);

    const reloadAccounts = useCallback(async () => {
        try {
            const res = await api.send('mail.accountList', {});
            setAccounts(res.accounts);
            // Son propre échec seulement : cette relecture suit chaque
            // `live.changed` et chaque échec d'une commande, et effacerait le
            // bandeau d'un geste à peine affiché.
            setError((current) => (current?.message === ACCOUNTS_LOAD_ERROR ? null : current));
        } catch (e) {
            // Toujours cette phrase : c'est elle que le succès suivant reconnaît.
            setError({ message: ACCOUNTS_LOAD_ERROR, code: errorNote(e, ACCOUNTS_LOAD_ERROR).code });
        } finally {
            setAccountsLoading(false);
        }
    }, []);

    /**
     * Reload the list *and* tell the dashboard widget its count moved: every path
     * that adds or removes a mailbox goes through here, the widget subscribing to
     * `mail.accountCount`.
     */
    const reloadAfterAccountChange = useCallback(async () => {
        invalidate('mail.accountCount');
        await reloadAccounts();
    }, [reloadAccounts]);

    // C'est `live.changed` qui prévient d'un nouveau message, qu'il vienne d'un
    // autre membre ou de la synchro de fond.
    useEffect(() => {
        return onResourceChange('mail.accountList', () => {
            // Une relecture réordonne la liste sous le pointeur ; jamais en plein
            // glisser-déposer.
            if (!draggingRef.current) void reloadAccounts();
        });
    }, [reloadAccounts]);

    // L'avancement d'une relève arrive par trames : elles animent la barre, et
    // `mail.accountList` fait foi, qui rend le même couple à chaque relecture.
    // Rien à redemander, et la liste ne se réordonne pas sous le pointeur, la
    // trame ne touchant que deux champs du compte qu'elle nomme.
    useEffect(
        () =>
            onServerEvent(MAIL_SYNC_PROGRESS_EVENT, mailSyncProgressSchema, (frame) =>
                setAccounts((current) =>
                    current.map((a) =>
                        a.id === frame.accountId ? { ...a, syncing: frame.syncing, syncProgress: frame.progress } : a
                    )
                )
            ),
        []
    );

    // Une boîte qui n'est plus dans la liste ne peut pas rester sélectionnée :
    // supprimée depuis ses réglages, retirée par un autre membre ou départagée,
    // la face du compte n'aurait plus rien à montrer, pas même sa flèche de
    // retour. La sélection tombe, et l'effet suivant ramène à la liste.
    useEffect(() => {
        if (accountsLoading || selectedAccountId === null) return;
        if (!accounts.some((a) => a.id === selectedAccountId)) setSelectedAccountId(null);
    }, [accounts, accountsLoading, selectedAccountId]);

    // De même pour un dossier que le serveur de mail ne liste plus : la relève
    // l'a retiré de l'arbre, ses messages ne sont plus à montrer.
    useEffect(() => {
        if (foldersLoading || selectedFolderId === null) return;
        if (!folders.some((f) => f.id === selectedFolderId)) setSelectedFolderId(null);
    }, [folders, foldersLoading, selectedFolderId]);

    useEffect(() => {
        // Driven only by the id actually changing, not by every render, so the
        // manual back-arrow toggle (same id, `showAccountList` flipped locally) is
        // never overridden. A selection turning null must still fall back to the
        // list, or slide 2 would be stuck empty with no way back to it.
        setShowAccountList(selectedAccountId === null);
    }, [selectedAccountId]);

    // Les trois niveaux profonds de Mail, déclarés au moteur de présence : compte,
    // dossier, message ouvert ; la racine `view:mail` vient de l'accueil. Le
    // compte visé est son identifiant nu, appliqué dès que la liste est chargée ;
    // un compte absent s'ignore.
    useLiveItemTarget(
        'l1',
        selectedAccountId === null ? null : String(selectedAccountId),
        !accountsLoading,
        (value) => {
            if (value === null) {
                setSelectedAccountId(null);
                return;
            }
            const id = Number(value);
            if (!accounts.some((a) => a.id === id)) return;
            setSelectedAccountId(id);
            setMobileView('messages');
        }
    );
    const folderTarget = useLiveSegment('l2', selectedFolderId === null ? null : String(selectedFolderId));
    // Le mail ouvert est un lieu à part entière : sans ce niveau, deux personnes
    // qui lisent deux messages du même dossier ont le même chemin, et le serveur
    // leur envoie mutuellement leurs curseurs par-dessus des popups qui ne
    // montrent pas la même chose.
    const messageTarget = useLiveSegment('l3', openMessageId === null ? null : String(openMessageId));
    useSubView(selectedAccountId !== null && !showAccountList ? 'account' : null);

    // Le dossier visé attend l'arborescence de son compte. La cible est redonnée
    // à chaque rendu tant qu'elle n'est pas atteinte : cette garde attend que les
    // données arrivent, sans rien à acquitter ni à mémoriser.
    useEffect(() => {
        if (!folderTarget) return;
        if (folderTarget.value === null) return;
        const id = Number(folderTarget.value);
        // `loadFolders` sélectionne d'office la boîte de réception : on ne
        // corrige qu'une fois l'arborescence du compte visé effectivement là.
        if (!folders.some((f) => f.id === id)) return;
        setSelectedFolderId(id);
    }, [folderTarget, folders]);

    /**
     * Les règles de la boîte ouverte, relues sans bruit comme l'arborescence :
     * une boîte encore verrouillée les rend à l'ouverture de leur liste.
     */
    const refreshRules = useCallback(async () => {
        const accountId = selectedAccountIdRef.current;
        if (accountId === null) return;
        try {
            const res = await api.send('mail.ruleList', { accountId });
            if (selectedAccountIdRef.current === accountId) setRules(res.rules);
        } catch {
            // Les règles affichées restent : leur liste relit à son ouverture.
        }
    }, []);

    const loadFolders = useCallback(
        async (accountId: number) => {
            setFoldersLoading(true);
            try {
                const res = await withSecrecy(() => api.send('mail.folderList', { accountId }));
                setFolders(res.folders);
                setError(null);
                void refreshRules();
                // Land on the inbox by default.
                const inbox = res.folders.find((f) => f.specialUse === 'inbox') ?? res.folders[0] ?? null;
                setSelectedFolderId(inbox?.id ?? null);
            } catch (e) {
                setFolders([]);
                setSelectedFolderId(null);
                setError(errorNote(e, 'Chargement des dossiers impossible.'));
                // Le serveur vient d'inscrire l'échec sur le compte : relire la
                // liste fait apparaître la pastille et le bandeau sans que
                // l'utilisateur ait à redemander quoi que ce soit.
                invalidate('mail.accountList');
            } finally {
                setFoldersLoading(false);
            }
        },
        [refreshRules]
    );

    useEffect(() => {
        setMessages([]);
        closeMessage();
        setSelectedFolderId(null);
        setRules([]);
        setRulesOpen(false);
        if (selectedAccountId !== null) void loadFolders(selectedAccountId);
        else setFolders([]);
    }, [selectedAccountId, loadFolders]);

    /**
     * Relit l'arborescence sans toucher à la sélection, ce qui remet les compteurs
     * de non-lus d'aplomb après une relève de fond. Pas `loadFolders`, qui
     * retomberait d'office sur la boîte de réception ; pas de `foldersLoading` ni
     * de `withSecrecy` : un rafraîchissement que personne n'a demandé ne doit pas
     * faire surgir l'invite de déverrouillage.
     */
    const refreshFolders = useCallback(async () => {
        const accountId = selectedAccountIdRef.current;
        // Pendant un glissé, l'arbre ne doit pas se refaire sous le pointeur :
        // la fin du geste relit.
        if (accountId === null || draggingRef.current) return;
        const { seq } = folderEditsRef.current;
        try {
            const res = await api.send('mail.folderList', { accountId });
            if (selectedAccountIdRef.current !== accountId) return;
            if (folderEditsRef.current.seq !== seq || folderEditsRef.current.pending > 0) return;
            setFolders(res.folders);
        } catch {
            // On garde l'arborescence affichée : elle reste vraie à un tick près.
        }
    }, []);

    /**
     * One page of the local cache. A null `nextCursor` isn't necessarily the end
     * of the mailbox, only the end of what has been pulled so far, so this reaches
     * past it once, backfilling an older batch from IMAP and re-reading the page.
     * `reachedStart` is the real end of the folder, and the only thing that stops
     * the scroll for good.
     *
     * Rend `false` si la lecture a échoué.
     */
    const loadMessages = useCallback(async (folderId: number, cursor: MailMessageCursor | null): Promise<boolean> => {
        // La lecture appartient au dossier ouvert au moment où elle part ; passé
        // ce point, plus rien ne s'écrit si la sélection a bougé. L'indicateur de
        // chargement appartient déjà à la nouvelle lecture, qui l'éteindra.
        const run = folderRunRef.current;
        const stale = () => folderRunRef.current !== run;
        setMessagesLoading(true);
        setLoadFailed(false);
        if (cursor === null) setFirstPageLoading(true);
        try {
            const page = await withSecrecy(() =>
                api.send('mail.messageList', { folderId, cursor, limit: MESSAGE_PAGE_SIZE })
            );
            if (stale()) return true;
            const messages = page.messages;
            setMessages((prev) => (cursor === null ? messages : [...prev, ...messages]));
            setNextCursor(page.nextCursor);
            setError(null);
            // Posée ici, et pas au bout : à partir de cette ligne, ce qui est à
            // l'écran est bien le dossier sélectionné. Ce qui suit ne fait que
            // l'allonger par le bas, et n'a donc plus à masquer quoi que ce soit.
            if (cursor === null) setFirstPageLoading(false);

            if (page.nextCursor !== null) {
                setReachedFolderStart(false);
                return true;
            }
            // Le cache est tout ce qu'une boîte en pause a à montrer.
            if (selectedPausedRef.current) {
                setReachedFolderStart(true);
                return true;
            }

            // Le cache est épuisé : une seule incursion vers le passé, dont les
            // lignes se posent sous celles déjà affichées.
            const older = await withSecrecy(() =>
                api.send('mail.folderBackfill', { folderId, limit: BACKFILL_BATCH_SIZE })
            );
            if (stale()) return true;
            setReachedFolderStart(older.reachedStart);
            if (older.addedCount === 0) return true;

            const refetched = await withSecrecy(() =>
                api.send('mail.messageList', {
                    folderId,
                    cursor: cursorOf(messages[messages.length - 1]) ?? cursor,
                    limit: MESSAGE_PAGE_SIZE
                })
            );
            if (stale()) return true;
            setMessages((prev) => [...prev, ...refetched.messages]);
            setNextCursor(refetched.nextCursor);
            return true;
        } catch (e) {
            if (stale()) return true;
            setLoadFailed(true);
            setError(errorNote(e, 'Chargement des messages impossible.'));
            invalidate('mail.accountList');
            return false;
        } finally {
            if (!stale()) {
                setMessagesLoading(false);
                if (cursor === null) setFirstPageLoading(false);
            }
        }
    }, []);

    /**
     * Rafraîchissement du dossier ouvert : une seule page 0, fusionnée en tête.
     * `nextCursor` et `reachedFolderStart` ne bougent pas, ils décrivent la queue
     * de la liste. C'est le pendant client de la réconciliation serveur, qui porte
     * précisément sur cette page.
     */
    const refreshMessageHead = useCallback(async () => {
        const folderId = selectedFolderIdRef.current;
        if (folderId === null) return;
        // Une page est déjà en vol : elle écrit `messages` aussi, et la fusion
        // partirait d'un état qu'elle est en train de remplacer.
        if (messagesLoadingRef.current) return;
        // Rien à préserver : le chemin normal (avec son backfill) est plus juste
        // qu'une fusion, et il remet `nextCursor` d'aplomb.
        if (messagesRef.current.length === 0) {
            void loadMessages(folderId, null);
            return;
        }
        try {
            const page = await api.send('mail.messageList', { folderId, cursor: null, limit: MESSAGE_PAGE_SIZE });
            if (selectedFolderIdRef.current !== folderId) return;
            setMessages((prev) => mergeHead(prev, page.messages));
            // La fiche ouverte doit porter les mêmes drapeaux que sa ligne.
            setSelectedMessage((prev) => {
                if (!prev) return prev;
                const fresh = page.messages.find((m) => m.id === prev.id);
                return fresh ? { ...prev, flags: fresh.flags } : prev;
            });
        } catch {
            // Ce qui est à l'écran reste valable : pas de bandeau d'erreur pour un
            // rafraîchissement que l'utilisateur n'a pas demandé.
        }
    }, [loadMessages]);

    // Le signal `live.changed`, mais pour ce qu'on est en train de lire : sans ces
    // deux abonnements, la liste ouverte garderait ses messages, ses drapeaux et
    // ses compteurs jusqu'au changement de dossier.
    useEffect(() => onResourceChange('mail.folderList', () => void refreshFolders()), [refreshFolders]);
    useEffect(() => onResourceChange('mail.messageList', () => void refreshMessageHead()), [refreshMessageHead]);
    useEffect(() => onResourceChange('mail.ruleList', () => void refreshRules()), [refreshRules]);

    // Les `live.changed` émis pendant une coupure de socket ne sont annoncés à
    // personne : une relecture au retour, donc, sans quoi une veille de la machine
    // laisse la vue figée sur l'état d'avant. `onSocketOpen` appelle aussi tout de
    // suite quand la socket est déjà ouverte : c'est le chargement initial.
    useEffect(
        () =>
            onSocketOpen(() => {
                void reloadAccounts();
                void refreshFolders();
                void refreshMessageHead();
                void refreshRules();
            }),
        [reloadAccounts, refreshFolders, refreshMessageHead, refreshRules]
    );

    /**
     * Debounced search over the whole folder cache. It has to be a server round
     * trip rather than a filter over `messages`: that array only holds the pages
     * scrolled so far, and the envelopes are encrypted at rest.
     *
     * `cancelled` covers the half of the race the debounce doesn't: a request
     * already in flight when the query changes would otherwise land after the
     * newer one and overwrite fresher results with staler ones.
     */
    useEffect(() => {
        // Une sélection appartient à la liste où elle a été faite, et la
        // recherche en montre une autre.
        setCheckedIds(new Set());
        const query = search.trim();
        const { issues, empty } = parseMailQuery(query);
        // Rien à chercher : des blancs, ou un mot-clé qui attend encore sa valeur.
        if ((empty && issues.length === 0) || selectedFolderId === null) {
            setSearchResults(null);
            setSearchTruncated(false);
            setSearching(false);
            return;
        }
        // Une recherche illisible ne part pas : la ligne sous le champ dit pourquoi.
        if (issues.length > 0) {
            setSearchResults([]);
            setSearchTruncated(false);
            setSearching(false);
            return;
        }
        let cancelled = false;
        setSearching(true);
        const timer = setTimeout(() => {
            void (async () => {
                try {
                    const res = await withSecrecy(() =>
                        api.send('mail.messageSearch', {
                            folderId: selectedFolderId,
                            query,
                            limit: SEARCH_RESULT_LIMIT
                        })
                    );
                    if (cancelled) return;
                    setSearchResults(res.messages);
                    setSearchTruncated(res.truncated);
                    setSearchRemote(res.remote);
                    setError(null);
                } catch (e) {
                    if (cancelled) return;
                    setSearchResults([]);
                    setSearchTruncated(false);
                    setSearchRemote(false);
                    setError(errorNote(e, 'Recherche impossible.'));
                } finally {
                    if (!cancelled) setSearching(false);
                }
            })();
        }, SEARCH_DEBOUNCE_MS);
        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [search, selectedFolderId, searchRun]);

    /**
     * Relève douce du dossier ouvert, à la demande : côté serveur la même passe
     * que la synchro de fond, puis la tête de liste est fusionnée ici. Rien n'est
     * jeté : la position de défilement et les pages déjà déroulées survivent.
     *
     * Une relève déjà en vol pour le même dossier n'est pas relancée, c'est la
     * garde du double-clic ; changer de dossier, en revanche, la périme.
     */
    /**
     * Relève ce qui est ouvert : le dossier s'il y en a un, l'arborescence de la
     * boîte sinon. Le bouton portait autrefois le seul cas du dossier et se
     * désactivait sans lui, c'est-à-dire exactement quand il était le seul
     * recours : une boîte dont les dossiers n'ont pas pu être lus n'offrait plus
     * rien du tout.
     */
    const syncNow = useCallback(async () => {
        const accountId = selectedAccountIdRef.current;
        const folderId = selectedFolderIdRef.current;
        const run = folderRunRef.current;
        if (accountId === null || syncRunRef.current === run) return;
        syncRunRef.current = run;
        setRefreshing(true);
        setError(null);
        try {
            if (folderId === null) {
                await loadFolders(accountId);
                return;
            }
            await withSecrecy(() => api.send('mail.folderSync', { folderId }));
            if (folderRunRef.current !== run) return;
            await refreshMessageHead();
            await refreshFolders();
        } catch (e) {
            if (folderRunRef.current === run) setError(errorNote(e, 'Relève impossible.'));
        } finally {
            if (syncRunRef.current === run) {
                syncRunRef.current = null;
                setRefreshing(false);
            }
        }
    }, [loadFolders, refreshMessageHead, refreshFolders]);

    /**
     * Ouvrir un dossier : la page la plus récente d'abord, depuis le cache local,
     * donc immédiate, puis une relève IMAP dont seule la tête de liste est
     * refusionnée. Les deux paliers suivent ce chemin : une boîte gardée n'a pas
     * de relève de fond, et c'est ici qu'elle se met à jour. Pas de relève après
     * un chargement en échec : elle buterait au même endroit, et chaque refus
     * d'identifiants rapproche du blocage du serveur de mail.
     */
    const openFolder = useCallback(
        async (folderId: number) => {
            const run = folderRunRef.current;
            const loaded = await loadMessages(folderId, null);
            if (!loaded || folderRunRef.current !== run || selectedPausedRef.current) return;
            await syncNow();
            // Puis les corps récents, par lots courts, tant qu'on est sur ce
            // dossier : c'est un confort, pas une lecture demandée, donc un
            // échec s'arrête là sans bruit et le prochain passage reprendra.
            try {
                let remaining = 1;
                while (remaining > 0 && folderRunRef.current === run) {
                    remaining = (await api.send('mail.folderPrefetch', { folderId })).remaining;
                }
            } catch {
                // Voir ci-dessus.
            }
        },
        [loadMessages, syncNow]
    );

    useEffect(() => {
        // Tout ce qui est encore en vol appartient au dossier qu'on quitte : ce
        // jeton le périme d'un coup, y compris les étapes pas encore parties.
        folderRunRef.current += 1;
        closeMessage();
        setReachedFolderStart(false);
        setCheckedIds(new Set());
        // A query only ever means something for the folder it was typed in.
        setSearch('');
        if (selectedFolderId !== null) void openFolder(selectedFolderId);
        else setMessages([]);
    }, [selectedFolderId, openFolder]);

    /*
     * The paginated list and the search results are two views of the same rows, so
     * every local row mutation has to hit both: otherwise marking a message read
     * from a search result leaves it bold the moment you clear the query.
     * `searchResults` stays `null` when not searching, so the second update is a
     * no-op then.
     */
    const patchMessage = useCallback((id: number, patch: Partial<MailMessageSummary['flags']>) => {
        const apply = (list: MailMessageSummary[]) =>
            list.map((m) => (m.id === id ? { ...m, flags: { ...m.flags, ...patch } } : m));
        setMessages(apply);
        setSearchResults((prev) => (prev ? apply(prev) : prev));
    }, []);

    const dropMessage = useCallback((id: number) => {
        const apply = (list: MailMessageSummary[]) => list.filter((m) => m.id !== id);
        setMessages(apply);
        setSearchResults((prev) => (prev ? apply(prev) : prev));
    }, []);

    const dropMessages = useCallback((ids: ReadonlySet<number>) => {
        const apply = (list: MailMessageSummary[]) => list.filter((m) => !ids.has(m.id));
        setMessages(apply);
        setSearchResults((prev) => (prev ? apply(prev) : prev));
    }, []);

    /** Le même patch de drapeaux sur plusieurs lignes, ou sur toutes (`null`). */
    const patchMessages = useCallback(
        (ids: ReadonlySet<number> | null, patch: Partial<MailMessageSummary['flags']>) => {
            const apply = (list: MailMessageSummary[]) =>
                list.map((m) => (ids === null || ids.has(m.id) ? { ...m, flags: { ...m.flags, ...patch } } : m));
            setMessages(apply);
            setSearchResults((prev) => (prev ? apply(prev) : prev));
        },
        []
    );

    const toggleChecked = useCallback((message: MailMessageSummary) => {
        setCheckedIds((prev) => {
            const next = new Set(prev);
            if (!next.delete(message.id)) next.add(message.id);
            return next;
        });
    }, []);

    /**
     * Les drapeaux des lignes cochées, en un seul aller-retour : le serveur
     * pose un STORE sur le lot, et la liste se corrige ici sans relecture.
     */
    async function markChecked(seen: boolean): Promise<void> {
        const folderId = selectedFolderIdRef.current;
        if (folderId === null || checkedIds.size === 0) return;
        // Optimiste aussi ; sur refus, la tête de liste se relit, le cache
        // n'ayant pas bougé.
        const ids = checkedIds;
        patchMessages(ids, { seen });
        setCheckedIds(new Set());
        try {
            await withSecrecy(() =>
                api.send('mail.messageSetFlagsMany', { folderId, messageIds: [...ids], flags: { seen } })
            );
            void refreshFolders();
        } catch (e) {
            void refreshMessageHead();
            setError(errorNote(e, 'Action impossible.'));
        }
    }

    /**
     * Les lignes cochées, rangées dans un dossier choisi ou créé pour
     * l'occasion. Elles quittent la liste tout de suite ; sur refus, la tête
     * de liste se relit.
     */
    async function moveChecked(): Promise<void> {
        const folderId = selectedFolderIdRef.current;
        const accountId = selectedAccountIdRef.current;
        if (folderId === null || accountId === null || checkedIds.size === 0) return;
        const ids = checkedIds;
        const input: MoveToFolderInput = { count: ids.size, folders, fromFolderId: folderId };
        const choice = await OpenPopup<MoveToFolderResult>(MOVE_TO_FOLDER_POPUP, input);
        if (!choice) return;
        try {
            const toFolderId =
                choice.kind === 'folder'
                    ? choice.folderId
                    : (
                          await withSecrecy(() =>
                              api.send('mail.folderCreate', { accountId, parentId: null, name: choice.name.trim() })
                          )
                      ).folder.id;
            dropMessages(ids);
            setCheckedIds(new Set());
            const all = [...ids];
            for (let at = 0; at < all.length; at += MOVE_BATCH_SIZE) {
                const messageIds = all.slice(at, at + MOVE_BATCH_SIZE);
                await withSecrecy(() => api.send('mail.messageMoveMany', { folderId, messageIds, toFolderId }));
            }
        } catch (e) {
            void refreshMessageHead();
            setError(errorNote(e, 'Ces messages n’ont pas pu être déplacés.'));
        }
        void refreshFolders();
    }

    /** Tout le dossier côté serveur, messages jamais relevés compris : d'où la confirmation. */
    async function markFolderRead(folder: MailFolder): Promise<void> {
        const confirmed = await OpenPopup<boolean>(MAIL_CONFIRM_POPUP, {
            title: 'Tout marquer comme lu ?',
            message: `Tous les messages de « ${folder.name} » seront marqués lus sur le serveur de mail, y compris ceux qui n’ont pas encore été relevés ici.`,
            confirmLabel: 'Marquer lus'
        });
        if (!confirmed) return;
        try {
            await withSecrecy(() =>
                api.send('mail.messageSetFlagsMany', { folderId: folder.id, messageIds: null, flags: { seen: true } })
            );
            if (selectedFolderIdRef.current === folder.id) patchMessages(null, { seen: true });
            void refreshFolders();
        } catch (e) {
            setError(errorNote(e, 'Action impossible.'));
        }
    }

    /** Un dossier de plus, sous `parent` ou à la racine, ouvert aussitôt. */
    async function createFolder(parent: MailFolder | null): Promise<void> {
        const accountId = selectedAccountIdRef.current;
        if (accountId === null) return;
        const input: FolderNameInput = {
            title: parent ? `Nouveau sous-dossier de « ${parent.name} »` : 'Nouveau dossier',
            name: '',
            confirmLabel: 'Créer'
        };
        const name = await OpenPopup<FolderNameResult>(FOLDER_NAME_POPUP, input);
        if (name === null) return;
        try {
            const res = await withSecrecy(() =>
                api.send('mail.folderCreate', { accountId, parentId: parent?.id ?? null, name })
            );
            await refreshFolders();
            setSelectedFolderId(res.folder.id);
        } catch (e) {
            setError(errorNote(e, 'Création du dossier impossible.'));
        }
    }

    async function renameFolder(folder: MailFolder): Promise<void> {
        const input: FolderNameInput = { title: 'Renommer le dossier', name: folder.name, confirmLabel: 'Renommer' };
        const name = await OpenPopup<FolderNameResult>(FOLDER_NAME_POPUP, input);
        if (name === null || name === folder.name) return;
        try {
            await withSecrecy(() => api.send('mail.folderRename', { folderId: folder.id, name }));
            await refreshFolders();
        } catch (e) {
            setError(errorNote(e, 'Renommage du dossier impossible.'));
        }
    }

    async function deleteFolder(folder: MailFolder): Promise<void> {
        const filing = rules.filter((rule) => rule.folderId === folder.id).length;
        const rulesNote =
            filing === 0
                ? ''
                : filing === 1
                  ? ' La règle qui range ici part avec lui.'
                  : ` Les ${filing} règles qui rangent ici partent avec lui.`;
        const confirmed = await OpenPopup<boolean>(MAIL_CONFIRM_POPUP, {
            title: 'Supprimer ce dossier ?',
            message: `« ${folder.name} » sera supprimé sur le serveur de mail. Selon le serveur, ses messages partent avec lui ou perdent seulement ce libellé.${rulesNote}`,
            confirmLabel: 'Supprimer'
        });
        if (!confirmed) return;
        try {
            await withSecrecy(() => api.send('mail.folderDelete', { folderId: folder.id }));
            setRules((prev) => prev.filter((rule) => rule.folderId !== folder.id));
            await refreshFolders();
        } catch (e) {
            setError(errorNote(e, 'Suppression du dossier impossible.'));
        }
    }

    /** Un geste sur les dossiers, puis l'arbre relu une fois que le serveur a répondu au dernier en cours. */
    async function editFolders(send: () => Promise<unknown>, failure: string): Promise<void> {
        const edits = folderEditsRef.current;
        edits.seq++;
        edits.pending++;
        try {
            await send();
        } catch (e) {
            setError(errorNote(e, failure));
        } finally {
            edits.pending--;
        }
        await refreshFolders();
    }

    /** L'ordre d'affichage, propre à DevEye : posé tout de suite, l'arbre relu fait foi si le serveur refuse. */
    function reorderFolders(ids: number[]): void {
        const accountId = selectedAccountIdRef.current;
        if (accountId === null) return;
        setFolders((prev) => {
            const byId = new Map(prev.map((f) => [f.id, f]));
            return ids.flatMap((id) => byId.get(id) ?? []);
        });
        void editFolders(
            () => api.send('mail.folderReorder', { accountId, ids }),
            'Réorganisation des dossiers impossible.'
        );
    }

    /** Un dossier rangé dans un autre, ou sorti à la racine, sur le serveur de mail. */
    function nestFolder(folder: MailFolder, parent: MailFolder | null): void {
        void editFolders(
            () => withSecrecy(() => api.send('mail.folderMove', { folderId: folder.id, parentId: parent?.id ?? null })),
            'Ce dossier n’a pas pu être rangé.'
        );
    }

    /** Range tout de suite ce qui correspond à `rule` dans `from` : une opération, qui se réduit. */
    async function applyRule(rule: MailRule, from: MailFolder): Promise<void> {
        if (rule.folderId === null || rule.folderId === from.id) return;
        const failed = 'Les messages n’ont pas pu être rangés.';
        try {
            await runTask<{ count: number }>(
                {
                    feature: manifest.id,
                    itemId: rule.accountId,
                    key: 'ruleApply',
                    title: 'Rangement des messages',
                    subject: from.name,
                    done: ({ count }) =>
                        count === 0
                            ? 'Aucun message à ranger.'
                            : `${count} message${count > 1 ? 's rangés' : ' rangé'}.`,
                    failed: (e) => errorNote(e, failed)
                },
                (task) =>
                    withSecrecy(() =>
                        api.send('mail.ruleApply', { ruleId: rule.id, folderId: from.id }, task.sendOptions)
                    )
            );
        } catch (e) {
            setError(errorNote(e, failed));
        }
        // Ce que la liste et la recherche montraient vient de partir, en tout ou en partie.
        setSearchRun((run) => run + 1);
        void refreshMessageHead();
        void refreshFolders();
    }

    /** Le formulaire d'une règle, puis ce qu'il a décidé ; `from` est le dossier qu'une règle range tout de suite. */
    async function openRuleForm(input: RulePopupInput, from: MailFolder | null): Promise<void> {
        const result = await OpenPopup<RulePopupResult>(RULE_POPUP, input);
        // Le formulaire a pu créer un dossier, même si sa règle a ensuite été refusée.
        await refreshFolders();
        if (!result) return;
        if (result.kind === 'deleted') {
            setRules((prev) => prev.filter((rule) => rule.id !== result.ruleId));
            return;
        }
        const saved = result.rule;
        setRules((prev) =>
            prev.some((rule) => rule.id === saved.id)
                ? prev.map((rule) => (rule.id === saved.id ? saved : rule))
                : [...prev, saved]
        );
        if (result.apply && from) await applyRule(saved, from);
    }

    /** La recherche en cours devient une règle, qui range d'abord ce qu'elle vient de trouver ici. */
    function createRuleFromSearch(): void {
        const accountId = selectedAccountIdRef.current;
        if (accountId === null || selectedFolder === null) return;
        // Un compte que la recherche n'a pas fini d'établir, ou pris sur le seul cache, ne s'annonce pas.
        const found =
            searching || searchResults === null || !searchRemote
                ? null
                : { count: searchResults.length, truncated: searchTruncated };
        void openRuleForm(
            {
                accountId,
                folders,
                rule: null,
                query: search.trim(),
                targetId: null,
                source: { folderId: selectedFolder.id, found }
            },
            selectedFolder
        );
    }

    /** Une règle écrite de zéro : elle range d'abord ce qui lui correspond dans la boîte de réception. */
    function addRule(targetId: number | null): void {
        const accountId = selectedAccountIdRef.current;
        if (accountId === null) return;
        const inbox = folders.find((f) => f.specialUse === 'inbox') ?? null;
        void openRuleForm(
            {
                accountId,
                folders,
                rule: null,
                query: '',
                targetId,
                source: inbox ? { folderId: inbox.id, found: null } : null
            },
            inbox
        );
    }

    /** « Appliquer maintenant » range la boîte de réception, que la règle trie. */
    function editRule(rule: MailRule): void {
        void openRuleForm(
            { accountId: rule.accountId, folders, rule, query: rule.query, targetId: rule.folderId, source: null },
            folders.find((f) => f.specialUse === 'inbox') ?? null
        );
    }

    /** La liste des règles, relue pour l'occasion : une boîte verrouillée demande ici son déverrouillage. */
    async function showRules(folderId: number | null): Promise<void> {
        const accountId = selectedAccountIdRef.current;
        if (accountId === null) return;
        setRulesFolderId(folderId);
        setRulesOpen(true);
        try {
            const res = await withSecrecy(() => api.send('mail.ruleList', { accountId }));
            if (selectedAccountIdRef.current === accountId) setRules(res.rules);
        } catch (e) {
            setRulesOpen(false);
            setError(errorNote(e, 'Chargement des règles impossible.'));
        }
    }

    function handleFolderAction(folder: MailFolder, action: FolderAction): void {
        switch (action) {
            case 'markAllRead':
                void markFolderRead(folder);
                return;
            case 'addChild':
                void createFolder(folder);
                return;
            case 'rules':
                // Les règles trient la boîte de réception : la sienne est la liste entière.
                void showRules(folder.specialUse === 'inbox' ? null : folder.id);
                return;
            case 'rename':
                void renameFolder(folder);
                return;
            case 'delete':
                void deleteFolder(folder);
                return;
        }
    }

    /**
     * Ouvre un message par son identifiant, et non par sa ligne : la
     * téléportation en vise un sans forcément tenir la ligne qui le porte, et
     * `mail.messageGet` n'a jamais eu besoin de plus.
     */
    const openMessage = useCallback(
        async (messageId: number, allowRemoteImages = false) => {
            setMessagePopupOpen(true);
            setOpenMessageId(messageId);
            setMessageLoading(true);
            // Keep showing the current content only while re-fetching the SAME
            // message (to unblock its images): opening a different one must never
            // flash the previous message's content, so clear it up front.
            setSelectedMessage((prev) => (prev && prev.id === messageId ? prev : null));
            try {
                const res = await withSecrecy(() => api.send('mail.messageGet', { messageId, allowRemoteImages }));
                setSelectedMessage({ ...res.message, flags: { ...res.message.flags, seen: true } });
                // Reflect the read state in the list without a full reload.
                patchMessage(messageId, { seen: true });
                // Servi par le cache des corps, le message n'a pas été marqué lu
                // par le serveur : c'est un geste à part, après l'affichage. Puis
                // le badge du dossier se relit : l'émetteur n'est pas prévenu de
                // sa propre écriture.
                void (res.message.flags.seen
                    ? refreshFolders()
                    : withSecrecy(() => api.send('mail.messageSetFlags', { messageId, flags: { seen: true } }))
                          .then(() => refreshFolders())
                          .catch((e: unknown) => setError(errorNote(e, 'Impossible de marquer le message lu.'))));
            } catch (e) {
                setError(errorNote(e, 'Ouverture du message impossible.'));
                invalidate('mail.accountList');
            } finally {
                setMessageLoading(false);
            }
        },
        [patchMessage, refreshFolders]
    );

    /**
     * Le message visé attend que son dossier soit posé (`folderTarget` éteint) et
     * que sa page soit lue : l'ouvrir plus tôt le ferait refermer aussitôt par
     * l'effet de changement de dossier. La cible est redonnée à chaque rendu tant
     * qu'elle n'est pas atteinte, comme celle du dossier.
     */
    useEffect(() => {
        if (!messageTarget || folderTarget || messagesLoading) return;
        if (messageTarget.value === null) {
            closeMessage();
            return;
        }
        void openMessage(Number(messageTarget.value));
    }, [messageTarget, folderTarget, messagesLoading, openMessage]);

    const selectedAccount = accounts.find((a) => a.id === selectedAccountId) ?? null;
    const accountStatus = selectedAccount ? describeAccountStatus(selectedAccount) : null;
    selectedAccountIdRef.current = selectedAccountId;
    selectedPausedRef.current = selectedAccount?.planPaused ?? false;
    const selectedFolder = folders.find((f) => f.id === selectedFolderId) ?? null;
    const ruleCountByFolder = useMemo(() => ruleCounts(rules), [rules]);

    /**
     * La reconnexion depuis le bandeau, là où l'on apprend qu'elle est
     * nécessaire : les réglages restent le chemin long. Seule la relève qui
     * suit dit si l'accès est revenu, et l'état qu'elle écrit n'est pas
     * diffusé à la session qui l'a lancée : la liste se relit après elle.
     */
    async function reconnect(): Promise<void> {
        if (!selectedAccount) return;
        setReconnecting(true);
        try {
            await reconnectAccount(selectedAccount);
            await syncNow();
            await reloadAccounts();
        } catch (e) {
            setError(errorNote(e, 'Reconnexion impossible.'));
        } finally {
            setReconnecting(false);
        }
    }

    // Reads the selection through the ref so the callback stays stable for the
    // whole session instead of being rebuilt on every mailbox pick.
    const openAccountForm = useCallback(
        async (account: MailAccount | null) => {
            const result: AccountPopupResult = await OpenPopup(ACCOUNT_POPUP, account);
            if (result === null) return;
            try {
                if (result === 'delete' && account) {
                    await api.send('mail.accountDelete', { id: account.id });
                    if (selectedAccountIdRef.current === account.id) setSelectedAccountId(null);
                }
                await reloadAfterAccountChange();
            } catch (e) {
                setError(errorNote(e, 'Action impossible.'));
            }
        },
        [reloadAfterAccountChange]
    );

    const withAccountBusy = useCallback(
        async (id: number, run: () => Promise<void>) => {
            setBusyAccounts((prev) => new Set(prev).add(id));
            try {
                await run();
                await reloadAccounts();
            } catch (e) {
                setError(errorNote(e, 'Action impossible.'));
            } finally {
                setBusyAccounts((prev) => {
                    const next = new Set(prev);
                    next.delete(id);
                    return next;
                });
            }
        },
        [reloadAccounts]
    );

    const handleAccountReorder = useCallback(
        (ids: number[]) => {
            setAccounts((prev) => {
                const byId = new Map(prev.map((a) => [a.id, a]));
                return ids.flatMap((id) => byId.get(id) ?? []);
            });
            api.send('mail.accountReorder', { ids }).catch((e: unknown) => {
                setError(errorNote(e, 'Réorganisation impossible.'));
                void reloadAccounts();
            });
        },
        [reloadAccounts]
    );

    const toggleAccountEnabled = useCallback(
        (a: MailAccount) =>
            void withAccountBusy(a.id, async () => {
                await api.send('mail.accountSetEnabled', { id: a.id, enabled: !a.enabled });
            }),
        [withAccountBusy]
    );

    /*
     * Everything handed down to `MessageList` below is a stable callback: the list
     * and its rows are memoized, so a fresh closure here would defeat that and
     * repaint every row on each refresh.
     */

    /**
     * Applies a flag change to a message, keeping the list row and (if open) the
     * popup in sync. Optimiste : la ligne change sous le doigt, le serveur de
     * mail répond une seconde plus tard, et un refus la remet comme avant.
     */
    const setMessageFlag = useCallback(
        async (message: MailMessageSummary, patch: Partial<{ seen: boolean; flagged: boolean }>): Promise<void> => {
            const apply = (flags: typeof patch) => {
                patchMessage(message.id, flags);
                setSelectedMessage((prev) =>
                    prev && prev.id === message.id ? { ...prev, flags: { ...prev.flags, ...flags } } : prev
                );
            };
            const previous: typeof patch = {};
            if (patch.seen !== undefined) previous.seen = message.flags.seen;
            if (patch.flagged !== undefined) previous.flagged = message.flags.flagged;
            apply(patch);
            try {
                await withSecrecy(() => api.send('mail.messageSetFlags', { messageId: message.id, flags: patch }));
                if (patch.seen !== undefined) void refreshFolders();
            } catch (e) {
                apply(previous);
                setError(errorNote(e, 'Action impossible.'));
            }
        },
        [patchMessage, refreshFolders]
    );

    const toggleSeen = useCallback(
        (message: MailMessageSummary): void => {
            void setMessageFlag(message, { seen: !message.flags.seen });
        },
        [setMessageFlag]
    );

    const toggleFlagged = useCallback(
        (message: MailMessageSummary): void => {
            void setMessageFlag(message, { flagged: !message.flags.flagged });
        },
        [setMessageFlag]
    );

    // Read through refs, never through the closure: depending on the open message
    // or the page cursor would re-create these on every selection and every page,
    // and a changed callback prop invalidates *every* memoized row at once.
    const openMessageIdRef = useRef<number | null>(null);
    openMessageIdRef.current = openMessageId;
    const nextCursorRef = useRef<MailMessageCursor | null>(null);
    nextCursorRef.current = nextCursor;

    const deleteMessage = useCallback(
        async (message: MailMessageSummary): Promise<void> => {
            const confirmed = await OpenPopup<boolean>(MAIL_CONFIRM_POPUP, {
                title: 'Supprimer ce message ?',
                message: `« ${message.subject || '(sans objet)'} » sera définitivement supprimé.`,
                confirmLabel: 'Supprimer'
            });
            if (!confirmed) return;
            try {
                await withSecrecy(() => api.send('mail.messageDelete', { messageId: message.id }));
                dropMessage(message.id);
                if (openMessageIdRef.current === message.id) closeMessage();
                void refreshFolders();
            } catch (e) {
                setError(errorNote(e, 'Suppression impossible.'));
            }
        },
        [dropMessage, refreshFolders]
    );

    const handleSelectMessage = useCallback(
        (message: MailMessageSummary) => void openMessage(message.id),
        [openMessage]
    );

    // Sans curseur, la suite reprend sous la dernière ligne affichée : une page
    // vide, puis l'incursion vers le passé. Repartir de la page 0 effacerait
    // tout ce qui a été déroulé.
    const handleLoadMore = useCallback(() => {
        const folderId = selectedFolderIdRef.current;
        if (folderId === null) return;
        const rows = messagesRef.current;
        void loadMessages(folderId, nextCursorRef.current ?? cursorOf(rows[rows.length - 1]));
    }, [loadMessages]);

    async function downloadAttachment(attachmentId: string): Promise<void> {
        if (!selectedMessage) return;
        try {
            const res = await withSecrecy(() =>
                api.send('mail.attachmentDownload', { messageId: selectedMessage.id, attachmentId })
            );
            window.open(res.downloadUrl, '_blank', 'noopener');
        } catch (e) {
            setError(errorNote(e, 'Téléchargement impossible.'));
        }
    }

    async function openCompose(): Promise<void> {
        const input: ComposeInput = { accounts, defaultAccountId: selectedAccountId };
        const sent = await OpenPopup<boolean>(COMPOSE_POPUP, input);
        if (sent && selectedFolderId !== null) void loadMessages(selectedFolderId, null);
    }

    // Une boîte qui vient d'autoriser toutes ses images les montre aussitôt sur le message ouvert.
    const openAllowsImages = accounts.some((a) => a.id === selectedMessage?.accountId && a.allowRemoteImages);
    const openBlockedId = selectedMessage?.remoteImagesBlocked ? selectedMessage.id : null;
    useEffect(() => {
        if (openAllowsImages && openBlockedId !== null) void openMessage(openBlockedId);
    }, [openAllowsImages, openBlockedId, openMessage]);

    /** Adds hostnames to the trusted-images list, then reloads the open message so it applies. */
    async function trustImageSources(domains: string[]): Promise<void> {
        try {
            const current = withSettingsDefaults((await api.send('mail.getSettings', {})).settings);
            const merged = Array.from(new Set([...current.trustedImageDomains, ...domains]));
            await api.send('mail.setSettings', { ...current, trustedImageDomains: merged });
            if (selectedMessage) void openMessage(selectedMessage.id);
        } catch (e) {
            setError(errorNote(e, 'Action impossible.'));
        }
    }

    function writeSearch(value: string, caret?: number): void {
        searchCaret.placeAfterWrite(caret);
        setSearch(value);
    }

    /**
     * Driven by the query, not by the results: during the debounce and the very
     * first request there are no results yet, and keying off those would leave
     * the unfiltered folder on screen with nothing saying a search is running.
     */
    const searchMode = searchIssue !== null || !parsedSearch.empty;
    const shownMessages = searchMode ? (searchResults ?? []) : messages;

    /**
     * One line under the search box while searching: how many matched, and whether
     * the search covered only the local cache. Without that, "3 messages trouvés"
     * in a folder holding thousands reads as a complete answer.
     */
    const searchStatus = ((): string | null => {
        if (!searchMode || searchIssue !== null) return null;
        if (searching || searchResults === null) return 'Recherche…';
        // The caveat is only warranted when the IMAP leg didn't run: with it,
        // the search really did cover the whole mailbox, bodies included.
        const scope = searchRemote ? '' : ', parmi ceux déjà synchronisés (serveur injoignable)';
        const count = searchResults.length;
        if (count === 0) return `Aucun message ne correspond${scope || ''}.`;
        const noun = `${count} message${count > 1 ? 's' : ''}`;
        if (searchTruncated) return `Plus de ${noun} : affichage des ${SEARCH_RESULT_LIMIT} plus récents.`;
        return `${noun} trouvé${count > 1 ? 's' : ''}${scope}.`;
    })();

    // L'état de la vue, posé une fois : les trois surfaces qui s'en servent (les
    // deux colonnes vides et le bouton de relève) répondaient chacune à leur
    // façon, et se contredisaient dès qu'une boîte n'avait pas de dossiers.
    const viewState = mailViewState({
        accountsLoading,
        foldersLoading,
        accounts,
        selectedAccount,
        folders,
        selectedFolderId
    });

    const refreshLabel = selectedFolderId === null ? 'Relever les dossiers' : 'Relever le dossier ouvert';

    const headline = accountsLoading
        ? 'Chargement…'
        : accounts.length === 0
          ? 'Aucune boîte mail configurée'
          : selectedFolder
            ? `${selectedFolder.name}${selectedFolder.unreadCount > 0 ? ` · ${selectedFolder.unreadCount} non lu${selectedFolder.unreadCount > 1 ? 's' : ''}` : ''}`
            : (selectedAccount?.displayName ?? 'Sélectionnez une boîte mail');

    // The messages step only exists once a folder is picked; anything else (no
    // account yet, a deleted one) falls back to the panel rather than to an
    // empty column with no way back.
    const mobileStep = selectedFolderId !== null ? mobileView : 'panel';

    return (
        <div className={styles.root}>
            <div className={styles.toolbar}>
                {mobileStep === 'messages' && (
                    <button
                        type='button'
                        className={`${styles.iconBtn} ${styles.mobileBack}`}
                        title='Retour aux dossiers'
                        aria-label='Retour aux dossiers'
                        onClick={() => setMobileView('panel')}
                    >
                        <span className='icon icon-arrow-left' />
                    </button>
                )}
                <p className={styles.headline}>{headline}</p>
                <div className={styles.toolbarActions}>
                    {/* La relève de ce qui est ouvert, à côté du bouton commun :
                        c'est un geste de fenêtre, pas un réglage. Elle fait le même
                        travail que la synchro de fond sans attendre son passage ; la
                        reconstruction du cache, elle, est dans l'onglet Avancé. */}
                    <button
                        type='button'
                        className={styles.iconBtn}
                        title={refreshLabel}
                        aria-label={refreshLabel}
                        disabled={selectedAccountId === null || refreshing}
                        onClick={() => void syncNow()}
                    >
                        <span className={`icon icon-refresh ${refreshing ? styles.spinning : ''}`} />
                    </button>
                    {/* Le bouton commun, comme partout. Sa cible suit la
                        sélection : la fonctionnalité quand aucune boîte n'est
                        ouverte, la boîte sélectionnée sinon ; ses onglets
                        (Général, Synchronisation, Chiffrement) remplacent les
                        deux popups artisanales d'avant. Partage et Permissions
                        viennent de la coquille ; l'onglet Partage n'est pas
                        proposé pour une boîte protégée, que le serveur
                        refuserait de projeter (chiffrée par le mot de passe). */}
                    <FeatureSettingsButton
                        scope={
                            selectedAccount
                                ? {
                                      kind: 'item',
                                      feature: 'mail',
                                      itemId: String(selectedAccount.id),
                                      itemLabel: selectedAccount.displayName,
                                      shareable: selectedAccount.securityTier === 'open'
                                  }
                                : { kind: 'feature', feature: 'mail' }
                        }
                        // Supprimée ou déplacée depuis ses réglages, la boîte
                        // n'est plus ici : la sélection retombe sur la liste.
                        onGone={() => setSelectedAccountId(null)}
                    />
                    <Button
                        variant='ghost'
                        icon='edit'
                        disabled={accounts.length === 0}
                        onClick={() => void openCompose()}
                    >
                        Nouveau message
                    </Button>
                </div>
            </div>

            {/* L'état de la boîte ouverte, avant même qu'on ait tenté quoi que ce
                soit : il est porté par le compte, écrit par la dernière opération
                d'où qu'elle vienne, et donc déjà là au premier affichage. C'est ce
                qui remplace le « la liste est vide, allez savoir pourquoi ». */}
            {accountStatus && (
                <div className={styles.accountAlert} data-tone={accountStatus.tone} role='status'>
                    <span className='icon icon-x-circle' />
                    <span>
                        {accountStatus.headline}
                        {selectedAccount?.lastSyncError && (
                            <span className={styles.accountAlertDetail}>{selectedAccount.lastSyncError}</span>
                        )}
                        {selectedAccount && canReconnect(selectedAccount) && (
                            <span className={styles.accountAlertAction}>
                                <Button variant='secondary' disabled={reconnecting} onClick={() => void reconnect()}>
                                    {reconnecting ? 'Connexion…' : `Reconnecter à ${providerLabel(selectedAccount)}`}
                                </Button>
                            </span>
                        )}
                    </span>
                </div>
            )}

            <ErrorNote note={error} />

            <PlanPausedNotice count={accounts.filter((a) => a.planPaused).length} one='boîte mail' many='boîtes mail' />

            {/* The sidebar width goes through a custom property rather than
                `grid-template-columns` directly: an inline shorthand would
                outrank the media query that collapses this to one column. */}
            <div
                className={styles.feature}
                data-mobile-view={mobileStep}
                style={{ '--mail-sidebar-width': showAccountList ? '300px' : '230px' } as React.CSSProperties}
            >
                <div className={styles.sidebar}>
                    {accountsLoading ? (
                        <p className={styles.empty}>Chargement…</p>
                    ) : accounts.length === 0 ? (
                        <div className={styles.emptyState}>
                            <p className={styles.empty}>Ajoutez une boîte IMAP/SMTP pour commencer.</p>
                            <Button icon='plus' onClick={() => void openAccountForm(null)}>
                                Ajouter une boîte mail
                            </Button>
                        </div>
                    ) : (
                        <AccountPanel
                            accounts={accounts}
                            selectedId={selectedAccountId}
                            busy={busyAccounts}
                            onSelect={(a) => {
                                setSelectedAccountId(a.id);
                                setShowAccountList(false);
                            }}
                            onToggle={toggleAccountEnabled}
                            onReorder={handleAccountReorder}
                            onDragStateChange={(active) => {
                                draggingRef.current = active;
                                if (!active) void refreshFolders();
                            }}
                            onAdd={() => void openAccountForm(null)}
                            folders={folders}
                            viewState={viewState}
                            selectedFolderId={selectedFolderId}
                            onSelectFolder={(f) => {
                                setSelectedFolderId(f.id);
                                setMobileView('messages');
                            }}
                            onFolderAction={handleFolderAction}
                            onFolderReorder={reorderFolders}
                            onFolderNest={nestFolder}
                            onAddFolder={() => void createFolder(null)}
                            ruleCounts={ruleCountByFolder}
                            onShowRules={() => void showRules(null)}
                            showList={showAccountList}
                            onShowList={() => setShowAccountList(true)}
                        />
                    )}
                </div>

                {/* The search bar sits outside the scrolling area, not inside it:
                    `.messageColumn` is both the scroll container and the
                    IntersectionObserver root for infinite scroll, so a bar within
                    it would slide away as soon as you scrolled the results. */}
                <div className={styles.messageColumnWrap}>
                    {selectedFolderId !== null && (
                        <>
                            <div className={styles.searchRow}>
                                <div className={styles.searchBar} ref={searchCaret.ref}>
                                    <TextInput
                                        type='search'
                                        placeholder='Rechercher : objet, expéditeur, destinataire…'
                                        aria-label='Rechercher dans ce dossier'
                                        maxLength={MAIL_SEARCH_QUERY_MAX_LENGTH}
                                        invalid={searchIssue !== null}
                                        value={search}
                                        onChange={(e) => setSearch(e.target.value)}
                                        onKeyDown={(e) => {
                                            if (e.key === 'Escape') setSearch('');
                                        }}
                                    />
                                    {search !== '' && (
                                        <button
                                            type='button'
                                            className={`${styles.iconBtn} ${styles.searchClear}`}
                                            title='Effacer la recherche'
                                            aria-label='Effacer la recherche'
                                            onClick={() => setSearch('')}
                                        >
                                            <span className='icon icon-x' />
                                        </button>
                                    )}
                                </div>
                                <Button
                                    variant='ghost'
                                    icon='branch'
                                    className={styles.searchRule}
                                    title='Ranger dans un dossier les messages qui correspondent à cette recherche, ceux-ci et les prochains'
                                    aria-label='Créer une règle'
                                    disabled={parsedSearch.empty || searchIssue !== null}
                                    onClick={createRuleFromSearch}
                                >
                                    <span className={styles.searchRuleLabel}>Créer une règle</span>
                                </Button>
                                <button
                                    type='button'
                                    className={styles.iconBtn}
                                    title='Ce qu’on peut écrire dans la recherche'
                                    aria-label='Ce qu’on peut écrire dans la recherche'
                                    onClick={openSearchHelp}
                                >
                                    <span className='icon icon-info' />
                                </button>
                            </div>
                            <SearchToolbar value={search} onChange={writeSearch} caretAt={searchCaret.caretAt} />
                        </>
                    )}

                    {searchIssue !== null && (
                        <p className={styles.searchIssue} role='status'>
                            {searchIssue}
                        </p>
                    )}

                    {searchStatus && (
                        <p className={styles.searchStatus}>
                            {searchStatus}
                            {/* Les résultats, d'un coup : c'est la liste qu'on
                                veut traiter en masse sans la dérouler. */}
                            {shownMessages.length > 0 && checkedIds.size < shownMessages.length && (
                                <Button
                                    variant='ghost'
                                    onClick={() => setCheckedIds(new Set(shownMessages.map((m) => m.id)))}
                                >
                                    Tout sélectionner
                                </Button>
                            )}
                        </p>
                    )}

                    <Reveal open={checkedIds.size > 0}>
                        <div className={styles.selectionBar} role='toolbar' aria-label='Messages sélectionnés'>
                            <span className={styles.selectionCount}>
                                {checkedIds.size} sélectionné{checkedIds.size > 1 ? 's' : ''}
                            </span>
                            {checkedIds.size < shownMessages.length && (
                                <Button
                                    variant='ghost'
                                    onClick={() => setCheckedIds(new Set(shownMessages.map((m) => m.id)))}
                                >
                                    Tout sélectionner
                                </Button>
                            )}
                            <Button variant='ghost' icon='eye-open' onClick={() => void markChecked(true)}>
                                Marquer lus
                            </Button>
                            <Button variant='ghost' icon='eye-close' onClick={() => void markChecked(false)}>
                                Marquer non lus
                            </Button>
                            <Button variant='ghost' icon='move-to-right' onClick={() => void moveChecked()}>
                                Déplacer
                            </Button>
                            <button
                                type='button'
                                className={styles.iconBtn}
                                title='Annuler la sélection'
                                aria-label='Annuler la sélection'
                                onClick={() => setCheckedIds(new Set())}
                            >
                                <span className='icon icon-x' />
                            </button>
                        </div>
                    </Reveal>

                    {/* Repère de la voile : `.messageColumn` défile, une voile
                        posée dedans partirait avec le contenu. */}
                    <div className={styles.messageArea}>
                        <div
                            className={`${styles.messageColumn} ${firstPageLoading ? styles.messageColumnBusy : ''}`}
                            ref={messageColumnRef}
                        >
                            {selectedFolderId !== null ? (
                                <MessageList
                                    // While a new query is in flight the previous
                                    // results stay up, so the list doesn't blink
                                    // empty on every keystroke.
                                    messages={shownMessages}
                                    selectedId={openMessageId}
                                    checkedIds={checkedIds}
                                    onToggleChecked={toggleChecked}
                                    onSelect={handleSelectMessage}
                                    onToggleSeen={toggleSeen}
                                    onToggleFlagged={toggleFlagged}
                                    onDelete={deleteMessage}
                                    onLoadMore={handleLoadMore}
                                    // Search returns its whole (capped) result set at
                                    // once, so there is nothing left to page through.
                                    hasMore={!searchMode && (nextCursor !== null || !reachedFolderStart)}
                                    loading={searchMode ? searching : messagesLoading}
                                    loadFailed={loadFailed}
                                    // The status line above already reports an empty
                                    // search, and "aucun message dans ce dossier"
                                    // would be plainly false while a query is on.
                                    emptyLabel={searchMode ? null : 'Aucun message dans ce dossier.'}
                                    scrollRootRef={messageColumnRef}
                                />
                            ) : (
                                <div className={styles.messageColumnEmpty}>
                                    <EmptyState state={viewState} busy={refreshing} onAction={() => void syncNow()} />
                                </div>
                            )}
                        </div>
                        {firstPageLoading && (
                            <div className={styles.listVeil} role='status' aria-label='Chargement du dossier'>
                                <span className={`icon icon-spinner ${styles.listVeilSpinner}`} aria-hidden='true' />
                            </div>
                        )}
                    </div>
                </div>
            </div>

            <AccountPopup />
            <ComposePopup />
            <ConfirmPopup />
            <FolderNamePopup />
            <MessageInfoPopup />
            <MoveToFolderPopup />
            {/* Avant le formulaire d'une règle, qui s'ouvre par-dessus cette liste. */}
            <RulesPopup
                open={rulesOpen}
                onClose={() => setRulesOpen(false)}
                rules={rules}
                folders={folders}
                folderId={rulesFolderId}
                guarded={selectedAccount?.securityTier === 'guarded'}
                onAdd={() => addRule(rulesFolderId)}
                onEdit={editRule}
            />
            <RulePopup />
            <MessagePopup
                open={messagePopupOpen}
                message={selectedMessage}
                loading={messageLoading}
                onClose={closeMessage}
                onLoadImages={() => selectedMessage && void openMessage(selectedMessage.id, true)}
                onTrustImageSources={(domains) => void trustImageSources(domains)}
                onToggleSeen={() => selectedMessage && toggleSeen(selectedMessage)}
                onToggleFlagged={() => selectedMessage && toggleFlagged(selectedMessage)}
                onDelete={() => selectedMessage && void deleteMessage(selectedMessage)}
                onDownloadAttachment={(id) => void downloadAttachment(id)}
                onShowInfo={() => selectedMessage && void OpenPopup(MESSAGE_INFO_POPUP, selectedMessage)}
            />
        </div>
    );
}

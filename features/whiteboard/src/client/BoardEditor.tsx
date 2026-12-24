import './excalidraw/assetPath';

import {
    Avatar,
    Button,
    ErrorNote,
    errorNote,
    FeatureSettingsButton,
    invalidate,
    LoadingVeil,
    StickyHeader,
    TextInput,
    useClientKey,
    useColorScheme,
    useCurrentUser,
    useDismissLayer,
    useRequestPopupWidth,
    useSecrecy,
    useLiveCursorsOff,
    useSecrecyHold,
    useWorkspaceMembers,
    userColorVar,
    type ErrorNoteInput
} from 'deveye-sdk-client';
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';

import type { BoardSummary, WhiteboardPeer } from '../contracts/domain';
import { manifest } from '../manifest';
import type { HostTools } from './excalidraw/Host';
import ExportDialog from './ExportDialog';
import { SEALED_TITLE, sealLabel } from './sealed';
import { useBoardSession, type SceneBridge, type SessionStatus } from './session';
import styles from './style.module.css';

/** Excalidraw et ses dépendances ne se chargent qu'à l'ouverture d'un tableau. */
const Host = lazy(() => import('./excalidraw/Host'));

const PREVIEW_EVERY_MS = 2 * 60_000;

const STATUS: Record<SessionStatus, { label: string; tone: 'ok' | 'busy' | 'warn' }> = {
    joining: { label: 'Connexion…', tone: 'busy' },
    synced: { label: 'Enregistré', tone: 'ok' },
    // Rien pendant qu'on dessine : « Enregistré » revient une fois au calme.
    sending: { label: '', tone: 'busy' },
    offline: { label: 'Hors ligne : reprise au retour du réseau', tone: 'warn' },
    quota: { label: 'Limite de stockage atteinte : les ajouts ne sont plus enregistrés', tone: 'warn' },
    tooLarge: { label: 'Tableau trop volumineux : les ajouts ne sont plus enregistrés', tone: 'warn' },
    saveFailed: { label: 'Échec d’enregistrement : nouvel essai en cours', tone: 'warn' },
    // Le voile et l'écran d'un tableau illisible disent déjà pourquoi rien ne se dessine.
    locked: { label: '', tone: 'warn' },
    unreadable: { label: '', tone: 'warn' },
    renewing: { label: 'Renouvellement de la clé du tableau…', tone: 'busy' }
};

const CLOSED = {
    removed: 'Ce tableau a été supprimé.',
    moved: 'Ce tableau a été déplacé vers un autre espace.',
    revoked: 'Vous n’avez plus accès à ce tableau.'
} as const;

/**
 * Un tableau ouvert : son en-tête (retour, titre, état, participants, gestes)
 * et Excalidraw sur toute la place qui reste. La vue fait la hauteur de la
 * popup : un canevas ne défile pas, il se déplace.
 */
export default function BoardEditor({
    boardId,
    board,
    canWriteRole,
    onBack
}: {
    boardId: number;
    board: BoardSummary | undefined;
    canWriteRole: boolean;
    onBack(): void;
}) {
    const [view, session] = useBoardSession(boardId);
    const scheme = useColorScheme();
    const secrecy = useSecrecy();
    const { status: keyStatus } = useClientKey(manifest);
    const theme = view.appearance.theme ?? scheme;
    const canWrite = view.canWrite && canWriteRole;
    // Le titre d'un tableau scellé n'existe en clair que dans la séance, qui l'a ouvert.
    const sealed = view.sealed || (board !== undefined && board.sealed !== null);
    const savedTitle = sealed ? view.title : (board?.title ?? view.title);
    const paused = view.status === 'locked' || view.status === 'unreadable';
    // Verrouillée, la session ne montre pas plus le titre que le dessin.
    const title = sealed && paused ? SEALED_TITLE : savedTitle.trim() || 'Sans titre';
    const [draft, setDraft] = useState<string | null>(null);
    const [renameError, setRenameError] = useState<ErrorNoteInput | null>(null);
    const tools = useRef<HostTools | null>(null);
    const [exportTools, setExportTools] = useState<HostTools | null>(null);
    const [exporting, setExporting] = useState(false);
    const drawnSincePreview = useRef(false);
    const canWriteRef = useRef(canWrite);
    canWriteRef.current = canWrite;

    useRequestPopupWidth(1600);
    // Échap sert à Excalidraw (désélectionner, quitter un outil) : il ne ferme pas la vue.
    useDismissLayer(true, null);
    // Les curseurs de la popup partiraient en clair, et pendant un trait leur trace est le trait :
    // un tableau scellé n'a que ceux de sa scène, scellés, quand elle a son canal.
    useLiveCursorsOff(sealed);
    // Un tableau scellé ne s'écrit que session déverrouillée : la tenir ouverte évite l'invite au milieu d'un trait.
    useSecrecyHold(view.sealed && !paused);

    // La session s'est verrouillée (son délai, le bouton de la barre du haut) : le dessin se voile. Un compte
    // qui valide chaque action n'a pas de session à tenir : la séance garde la clé du tableau tant qu'il est ouvert.
    const lockedOut = view.sealed && secrecy.enabled && !secrecy.alwaysPrompt && !secrecy.unlocked;
    useEffect(() => {
        if (lockedOut) session.lock();
        else void session.unlock();
    }, [lockedOut, session]);

    // Un membre vient de renouveler la clé de l'espace, ou de la confier à ce compte : la séance reprend sa
    // place sous les clés relues. Verrouiller et déverrouiller ont leur propre geste.
    const keyMark = keyStatus?.state === 'ready' ? `ready:${keyStatus.kid}` : (keyStatus?.state ?? null);
    const knownKey = useRef(keyMark);
    useEffect(() => {
        const before = knownKey.current;
        knownKey.current = keyMark;
        if (before === null || before === 'locked' || before === keyMark) return;
        if (keyMark?.startsWith('ready')) session.keysChanged();
    }, [keyMark, session]);

    const listedTitle = board && board.sealed !== null && 'title' in board.sealed ? board.sealed.title : null;
    useEffect(() => {
        if (listedTitle !== null) void session.retitle(listedTitle);
    }, [listedTitle, session, view.status]);

    const savePreview = useCallback(async () => {
        if (!drawnSincePreview.current || tools.current === null || !canWriteRef.current) return;
        drawnSincePreview.current = false;
        try {
            if (await session.savePreview(tools.current.preview())) invalidate('whiteboard.list');
        } catch {
            // Un aperçu manqué n'empêche rien : le suivant le remplacera.
        }
    }, [session]);

    useEffect(() => {
        const timer = setInterval(() => void savePreview(), PREVIEW_EVERY_MS);
        return () => {
            clearInterval(timer);
            void savePreview();
        };
    }, [savePreview]);

    const onReady = useCallback(
        (bridge: SceneBridge, hostTools: HostTools) => {
            session.bind(bridge);
            tools.current = hostTools;
            setExportTools(hostTools);
            // La popup s'ouvre par une animation qui fausse la mesure prise au montage.
            setTimeout(() => hostTools.refresh(), 450);
        },
        [session]
    );

    const commitTitle = (): void => {
        if (draft === null) return;
        const next = draft.trim();
        setDraft(null);
        if (next === savedTitle.trim()) return;
        setRenameError(null);
        session
            .rename(next)
            .then(() => invalidate('whiteboard.list'))
            .catch((e: unknown) => setRenameError(errorNote(e, 'Le tableau n’a pas pu être renommé.')));
    };

    const back = (): void => {
        void savePreview();
        onBack();
    };

    if (view.closed !== null) {
        return (
            <div className={styles.root}>
                <StickyHeader>
                    <header className={styles.header}>
                        <Button variant='ghost' icon='arrow-left' onClick={onBack}>
                            Tableaux
                        </Button>
                    </header>
                </StickyHeader>
                <p className={styles.emptyText}>{CLOSED[view.closed]}</p>
            </div>
        );
    }

    if (view.status === 'unreadable') {
        return (
            <div className={styles.root}>
                <StickyHeader>
                    <header className={styles.header}>
                        <Button variant='ghost' icon='arrow-left' onClick={onBack}>
                            Tableaux
                        </Button>
                    </header>
                </StickyHeader>
                <div className={styles.emptyState}>
                    <p className={styles.emptyTitle}>Ce tableau ne s’ouvre pas dans ce navigateur</p>
                    <p className={styles.emptyText}>
                        Il est chiffré de bout en bout, et les clés que ce navigateur tient n’ouvrent pas la sienne. Le
                        serveur ne peut pas le lire à votre place. S’il ne s’ouvre sur aucun de vos appareils, il ne
                        reste qu’à le supprimer, depuis la liste des tableaux.
                    </p>
                </div>
            </div>
        );
    }

    const status = canWrite || paused ? STATUS[view.status] : { label: 'Lecture seule', tone: 'ok' as const };
    return (
        <div className={styles.editor}>
            <StickyHeader>
                <header className={styles.editorHeader}>
                    <Button variant='ghost' icon='arrow-left' onClick={back}>
                        Tableaux
                    </Button>
                    {canWrite && !paused ? (
                        <TextInput
                            className={styles.titleInput}
                            aria-label='Titre du tableau'
                            placeholder='Sans titre'
                            maxLength={200}
                            value={draft ?? savedTitle}
                            onChange={(e) => setDraft(e.target.value)}
                            onBlur={commitTitle}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter') e.currentTarget.blur();
                            }}
                        />
                    ) : (
                        <h2 className={styles.editorTitle}>{title}</h2>
                    )}
                    {sealed && (
                        <span className={styles.sealedChip}>
                            <span className='icon icon-lock' aria-hidden='true' />
                            {sealLabel(keyStatus?.state === 'ready' ? keyStatus.protection : null)}
                        </span>
                    )}
                    <span className={styles.status} data-tone={status.tone} role='status'>
                        {status.label}
                    </span>
                    <span className={styles.editorActions}>
                        <Participants peers={view.peers} />
                        <Button
                            variant='ghost'
                            icon='download'
                            disabled={exportTools === null || paused}
                            onClick={() => setExporting(true)}
                        >
                            Exporter
                        </Button>
                        <FeatureSettingsButton
                            variant='ghost'
                            scope={{ kind: 'item', feature: 'whiteboard', itemId: String(boardId), itemLabel: title }}
                            onGone={onBack}
                        />
                    </span>
                </header>
            </StickyHeader>
            <ErrorNote note={renameError ?? view.error} />
            {view.unreadable > 0 && (
                <p className={styles.unreadableNote} role='status'>
                    {view.unreadable === 1
                        ? 'Un élément de ce tableau ne s’ouvre pas avec sa clé : il n’est pas dessiné.'
                        : `${view.unreadable} éléments de ce tableau ne s’ouvrent pas avec sa clé : ils ne sont pas dessinés.`}
                </p>
            )}
            <div className={styles.canvas}>
                {view.status === 'locked' && (
                    <div className={styles.lockedVeil}>
                        <span className={`icon icon-lock ${styles.lockedIcon}`} aria-hidden='true' />
                        <p className={styles.emptyTitle}>Session verrouillée</p>
                        <p className={styles.emptyText}>
                            Ce tableau est chiffré de bout en bout : il se rouvre avec votre mot de passe.
                            {view.initial !== null && ' Ce qui n’était pas encore enregistré le sera à ce moment-là.'}
                        </p>
                        <Button icon='unlock' onClick={() => void session.unlock()}>
                            Déverrouiller
                        </Button>
                    </div>
                )}
                {view.initial === null ? (
                    view.status !== 'locked' && <LoadingVeil label='Ouverture du tableau…' />
                ) : (
                    <Suspense fallback={<LoadingVeil label='Chargement de l’éditeur…' />}>
                        <Host
                            initialElements={view.initial.elements}
                            title={title}
                            canWrite={canWrite}
                            theme={theme}
                            appearance={view.appearance}
                            channel={view.channel}
                            cursorCodec={view.cursorCodec}
                            onReady={onReady}
                            onSceneChange={() => {
                                drawnSincePreview.current = true;
                                session.changed();
                            }}
                            onAppearance={(patch) => {
                                drawnSincePreview.current = true;
                                session.setAppearance(patch);
                            }}
                            onSelection={(ids) => session.selection(ids)}
                            onLaser={(on) => session.laser(on)}
                            onExportImage={() => setExporting(true)}
                        />
                    </Suspense>
                )}
            </div>
            {exportTools !== null && (
                <ExportDialog open={exporting} onClose={() => setExporting(false)} tools={exportTools} title={title} />
            )}
        </div>
    );
}

/**
 * Les autres participants, une bulle par compte bordée de sa couleur, comme la
 * présence de la barre du haut : un tableau partagé réunit aussi des membres
 * d'autres espaces, qu'elle ne montre pas.
 */
function Participants({ peers }: { peers: readonly WhiteboardPeer[] }) {
    const me = useCurrentUser();
    const members = useWorkspaceMembers();
    const people = [...new Map(peers.filter((p) => p.userId !== me?.id).map((p) => [p.userId, p])).values()];
    if (people.length === 0) return null;
    return (
        <span className={styles.participants}>
            {people.map((peer) => (
                <span
                    key={peer.userId}
                    className={styles.participant}
                    style={{ '--peer': userColorVar(peer.color) } as CSSProperties}
                >
                    <Avatar
                        user={members.find((m) => m.id === peer.userId)}
                        size={24}
                        title={peer.canWrite ? peer.name : `${peer.name} (lecture seule)`}
                    />
                </span>
            ))}
        </span>
    );
}

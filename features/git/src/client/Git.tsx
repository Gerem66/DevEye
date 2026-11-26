import { useCallback, useEffect, useRef, useState } from 'react';
import {
    Button,
    ErrorNote,
    errorNote,
    FeatureSettingsButton,
    invalidate,
    openFeature,
    PlanPausedNotice,
    StickyHeader,
    useActiveWorkspace,
    useLiveItemTarget,
    useLiveOutlines,
    useResourceVersion,
    useSubView,
    useWorkspaceMembers,
    useWorkspacePermissions,
    type ErrorNoteInput
} from 'deveye-sdk-client';
import type { FeatureViewProps } from '@deveye/types/sdk/client';
import type { GitCredential, GitRepo, GitRepoSyncState, GitRepoUsage } from '../contracts/domain';

import { api } from './api';
import RepoDetail from './RepoDetail';
import RepoDialog from './RepoDialog';
import RepoList from './RepoList';
import styles from './style.module.css';

/**
 * Cadence du sondage d'avancement de la liste. La commande sondée ne lit qu'une
 * table en mémoire du service, ni requête ni déchiffrement : à ce prix-là, une
 * seconde et demie donne une barre qui avance visiblement sans rien coûter.
 */
const SYNC_POLL_MS = 1_500;
const SYNC_POLL_MAX_MS = 30_000;

/**
 * Les dépôts de l'espace actif.
 *
 * Feature de premier rang et non un onglet des Projets : un dépôt appartient à
 * l'espace, plusieurs projets peuvent s'en servir, et certains n'en servent aucun.
 *
 * Rien ici n'est chiffré à l'étage de session : le dépôt et son cache vivent sous la
 * clé de l'espace, donc cette feature ne demande jamais de mot de passe.
 */
export function FeatureGit(_props: FeatureViewProps) {
    const permissions = useWorkspacePermissions();
    const canWrite = permissions.canFeature('git', 'write');
    const workspaceId = useActiveWorkspace()?.id ?? null;
    const members = useWorkspaceMembers();

    const [repos, setRepos] = useState<GitRepo[] | null>(null);
    /** Les jetons de l'espace : la ligne sous le titre en donne le compte. */
    const [credentials, setCredentials] = useState<GitCredential[]>([]);
    const [error, setError] = useState<ErrorNoteInput | null>(null);

    /** Le dépôt ouvert ; `null` = on est sur la liste. */
    const [openedId, setOpenedId] = useState<number | null>(null);
    const [opened, setOpened] = useState<{ repo: GitRepo; usage: GitRepoUsage[] } | null>(null);

    const [addOpen, setAddOpen] = useState(false);
    const [busy, setBusy] = useState(false);

    /**
     * Les synchronisations en cours, par dépôt. Sondées et non diffusées : les six
     * étapes d'un tour feraient sinon re-solliciter toute la liste six fois
     * d'affilée chez tous les membres de l'espace.
     */
    const [syncing, setSyncing] = useState<Map<number, GitRepoSyncState>>(new Map());

    const listVersion = useResourceVersion('git.list');
    const repoVersion = useResourceVersion('git.repo');
    const reloadRef = useRef<Promise<void> | null>(null);

    /** Un glisser-déposer est en cours : la liste ne doit pas bouger dessous. */
    const dragging = useRef(false);
    /** Une relecture est tombée pendant un glissé : elle attend la fin. */
    const pendingReload = useRef(false);

    /**
     * Présence : « qui regarde quel dépôt ». Un seul déclarant par niveau, ce
     * composant possède `l1`. Le même hook applique une téléportation vers un
     * dépôt : la cible est rendue tant qu'elle n'est pas atteinte, jamais
     * consommée, d'où l'attente de la liste (`ready`) pour vérifier qu'il existe
     * et l'ignorer s'il a disparu.
     */
    useLiveItemTarget('l1', openedId === null ? null : String(openedId), repos !== null, (value) => {
        if (value === null) {
            setOpenedId(null);
            return;
        }
        const id = Number(value);
        if (!Number.isInteger(id) || !repos?.some((r) => r.id === id)) return;
        setOpenedId(id);
    });
    const outlineFor = useLiveOutlines('l1');
    useSubView(opened ? 'repo' : null);

    const reload = useCallback(async () => {
        if (reloadRef.current) return reloadRef.current;
        const task = (async () => {
            try {
                const [list, creds] = await Promise.all([
                    api.send('git.repoList', {}),
                    api.send('git.credentialList', {})
                ]);
                setRepos(list.repos);
                setCredentials(creds.credentials);
                setError(null);
            } catch (e) {
                setError(errorNote(e, 'Impossible de charger les dépôts.'));
            }
        })();
        reloadRef.current = task;
        try {
            await task;
        } finally {
            reloadRef.current = null;
        }
    }, []);

    useEffect(() => {
        // Une relecture réordonne la liste sous le pointeur : jamais pendant un
        // glissé. Elle est retenue et rejouée au relâchement.
        if (dragging.current) {
            pendingReload.current = true;
            return;
        }
        void reload();
        // `listVersion` rejoue l'effet quand la ressource est invalidée, par notre
        // propre écriture ou par `live.changed` venu d'ailleurs.
    }, [reload, workspaceId, listVersion]);

    const onDragStateChange = useCallback(
        (active: boolean) => {
            dragging.current = active;
            if (!active && pendingReload.current) {
                pendingReload.current = false;
                void reload();
            }
        },
        [reload]
    );

    /**
     * Applique un ordre : on range d'abord localement, pour que la carte reste là
     * où on l'a lâchée, puis on persiste. Un échec revient au serveur, seul
     * détenteur de l'ordre réellement enregistré.
     */
    const reorder = useCallback(
        (ids: number[]) => {
            setRepos((prev) => {
                if (!prev) return prev;
                const byId = new Map(prev.map((r) => [r.id, r]));
                return ids.flatMap((id) => byId.get(id) ?? []);
            });
            // Relue d'abord : son succès efface l'erreur affichée.
            api.send('git.repoReorder', { ids }).catch((e: unknown) => {
                void reload().then(() => setError(errorNote(e, 'Réorganisation impossible.')));
            });
        },
        [reload]
    );

    useEffect(() => {
        let alive = true;
        /** Y avait-il quelque chose en cours au tour précédent ? */
        let had = false;
        let delay = SYNC_POLL_MS;
        let timer: ReturnType<typeof setTimeout> | undefined;

        const tick = async () => {
            try {
                const res = await api.send('git.syncStatuses', {});
                if (!alive) return;
                // Rien en cours, avant comme maintenant : pas de rendu pour rien.
                setSyncing((prev) =>
                    prev.size === 0 && res.statuses.length === 0
                        ? prev
                        : new Map(res.statuses.map((st) => [st.repoId, st]))
                );
                // La dernière synchronisation vient de s'achever : c'est
                // maintenant que la liste a du neuf à montrer (dates, compteurs).
                if (had && res.statuses.length === 0) invalidate('git.list', 'git.count');
                had = res.statuses.length > 0;
                delay = SYNC_POLL_MS;
            } catch {
                if (!alive) return;
                // Une coupure ne doit pas figer des bandes de progression à
                // l'écran : on repart d'une liste vide, le tour suivant corrigera.
                setSyncing((prev) => (prev.size === 0 ? prev : new Map()));
                // Un refus qui dure ne se redemande pas toutes les 1,5 s.
                delay = Math.min(delay * 2, SYNC_POLL_MAX_MS);
            }
            if (alive) timer = setTimeout(() => void tick(), delay);
        };

        void tick();
        return () => {
            alive = false;
            clearTimeout(timer);
        };
    }, [workspaceId]);

    /** Charge le dépôt ouvert et les projets qui s'en servent. */
    const loadOpened = useCallback(async (repoId: number) => {
        try {
            const res = await api.send('git.repoGet', { repoId });
            setOpened({ repo: res.repo, usage: res.usage });
            setError(null);
        } catch (e) {
            setError(errorNote(e, 'Impossible d’ouvrir ce dépôt.'));
            setOpenedId(null);
            setOpened(null);
        }
    }, []);

    useEffect(() => {
        if (openedId === null) {
            setOpened(null);
            return;
        }
        void loadOpened(openedId);
    }, [openedId, loadOpened, repoVersion]);

    const syncNow = async (repoId: number) => {
        setBusy(true);
        setError(null);
        try {
            await api.send('git.repoSyncNow', { repoId });
            // La vue du dépôt prend le relais : elle sonde l'avancement et pose son
            // voile ; ici on ne fait que déclencher.
            invalidate('git.repo');
            setError(null);
        } catch (e) {
            setError(errorNote(e, 'La synchronisation n’a pas pu être lancée.'));
        } finally {
            setBusy(false);
        }
    };

    /**
     * Ouvre un projet qui utilise ce dépôt, par la téléportation plutôt que par un
     * canal de navigation dédié : l'accueil sait déjà appliquer un chemin, garde
     * d'accès comprise. `openFeature` l'écrit ; le module ne l'écrit jamais.
     */
    const openProject = (projectId: number) => {
        openFeature('projects', projectId);
    };

    if (opened) {
        return (
            <RepoDetail
                repo={opened.repo}
                usage={opened.usage}
                members={members}
                canWrite={canWrite}
                busy={busy}
                error={error}
                onBack={() => setOpenedId(null)}
                onSyncNow={() => void syncNow(opened.repo.id)}
                onOpenProject={openProject}
            />
        );
    }

    return (
        <div className={styles.root}>
            <StickyHeader>
                <header className={styles.header}>
                    <div>
                        <h2 className={styles.heading}>Dépôts Git</h2>
                        {repos && (
                            <p className={styles.subheading}>
                                {repos.length} dépôt{repos.length > 1 ? 's' : ''} · {credentials.length} jeton
                                {credentials.length > 1 ? 's' : ''} d’accès
                            </p>
                        )}
                    </div>
                    <div className={styles.actions}>
                        {/* Les jetons sont une propriété de l'espace, pas d'un dépôt :
                        ils vivent dans Réglages → Sources, comme les sources de
                        toute feature. */}
                        <FeatureSettingsButton scope={{ kind: 'feature', feature: 'git' }} />
                        {canWrite && (
                            <Button icon='add' onClick={() => setAddOpen(true)}>
                                Ajouter un dépôt
                            </Button>
                        )}
                    </div>
                </header>
            </StickyHeader>

            <ErrorNote note={error} />

            {repos === null && <p className={styles.empty}>Chargement…</p>}

            {repos?.length === 0 && (
                <p className={styles.empty}>
                    Aucun dépôt pour l’instant.
                    {canWrite && ' Ajoutez-en un pour suivre ses commits, ses branches et ses pull requests.'}
                </p>
            )}

            {repos && (
                <PlanPausedNotice
                    count={repos.filter((r) => r.planPaused).length}
                    one='dépôt suivi'
                    many='dépôts suivis'
                />
            )}

            {repos && repos.length > 0 && (
                <RepoList
                    repos={repos}
                    syncing={syncing}
                    outlineFor={outlineFor}
                    canWrite={canWrite}
                    onOpen={setOpenedId}
                    onReorder={reorder}
                    onDragStateChange={onDragStateChange}
                />
            )}

            <RepoDialog
                open={addOpen}
                onClose={() => setAddOpen(false)}
                onSaved={(repoIds) => {
                    setAddOpen(false);
                    invalidate('git.list', 'git.count');
                    // Un dépôt qu'on vient d'ajouter seul s'ouvre : c'est ce qu'on
                    // voulait faire, et sa synchronisation démarre sous les yeux.
                    // À plusieurs, c'est la liste qui les montre.
                    if (repoIds.length === 1) setOpenedId(repoIds[0]);
                }}
            />
        </div>
    );
}

export default FeatureGit;

import { useCallback, useEffect, useRef, useState } from 'react';
import {
    ErrorNote,
    errorNote,
    invalidate,
    ReadOnlyNotice,
    settingsStyles as shell,
    useResourceVersion,
    useWorkspacePermissions,
    type ErrorNoteInput
} from 'deveye-sdk-client';
import type { SettingsPanelProps } from '@deveye/types/sdk/client';

import { loadBoard, setCardArchived } from './gestures';
import type { ProjectCard } from '../contracts/domain';
import { ArchivedCardDialog } from './History/ArchivedCardDialog';
import { History } from './History/History';
import { missingPermission } from './rights';

/**
 * L'histoire d'un projet, tâches archivées comprises, dans le dernier onglet de
 * ses réglages : on l'ouvre rarement, pour une question précise, et elle prenait
 * un onglet de la barre toute la journée pour ça.
 *
 * Deux droits distincts dans une seule liste : le reste de l'histoire demande la
 * permission « Consulter l'historique », les tâches archivées se lisent dès qu'on
 * voit le projet, parce que c'est d'ici seulement qu'on en restaure une, et que
 * l'archivage est la seule sortie d'une tâche.
 */
export default function ProjectHistoryPanel({ scope, canWrite }: SettingsPanelProps) {
    const projectId = scope.kind === 'item' ? Number(scope.itemId) : null;
    const permissions = useWorkspacePermissions();
    const item = projectId === null ? '' : String(projectId);
    const canHistory = permissions.canExtra('projects', 'history', item);
    const canTasks = canWrite && permissions.canExtra('projects', 'tasks', item);

    const [archived, setArchived] = useState<ProjectCard[] | null>(null);
    const [viewing, setViewing] = useState<ProjectCard | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<ErrorNoteInput | null>(null);
    /** Dite dans la popup de la tâche, que le refus laisse ouverte par-dessus le panneau. */
    const [restoreError, setRestoreError] = useState<ErrorNoteInput | null>(null);
    const version = useResourceVersion('projects.board');
    /** Ce que la lecture des archives a dit du projet : la restauration en dépend. */
    const confidential = useRef(false);

    const load = useCallback(async () => {
        if (projectId === null) return;
        try {
            const board = await loadBoard({ id: projectId }, true);
            setArchived(board.cards);
            confidential.current = board.confidential;
            setError(null);
        } catch (e) {
            setError(errorNote(e, 'Impossible de charger les tâches archivées.'));
        }
    }, [projectId]);

    useEffect(() => {
        void load();
    }, [load, version]);

    const restore = async () => {
        if (!viewing) return;
        setBusy(true);
        setRestoreError(null);
        try {
            await setCardArchived(
                { id: viewing.projectId, securityTier: confidential.current ? 'guarded' : 'open' },
                viewing,
                false
            );
            invalidate('projects.board', 'projects.list');
            setViewing(null);
        } catch (e) {
            setRestoreError(errorNote(e, 'La restauration a échoué.'));
        } finally {
            setBusy(false);
        }
    };

    if (projectId === null) return null;

    return (
        <div className={shell.section}>
            <ErrorNote note={error} />

            <div className={shell.field}>
                <span className={shell.sectionLabel}>Historique</span>
                <p className={shell.sectionHint}>
                    Une tâche archivée s’ouvre d’un clic, et c’est d’ici qu’elle se restaure.
                </p>
                {!canHistory && (
                    <ReadOnlyNotice>
                        {missingPermission('history')} : seules les tâches archivées paraissent ici.
                    </ReadOnlyNotice>
                )}
                <History
                    projectId={projectId}
                    withEvents={canHistory}
                    archivedCards={archived}
                    onOpenArchived={(card) => {
                        setRestoreError(null);
                        setViewing(card);
                    }}
                />
            </div>

            <ArchivedCardDialog
                open={viewing !== null}
                card={viewing}
                canWrite={canTasks}
                busy={busy}
                error={restoreError}
                onClose={() => setViewing(null)}
                onRestore={() => void restore()}
            />
        </div>
    );
}

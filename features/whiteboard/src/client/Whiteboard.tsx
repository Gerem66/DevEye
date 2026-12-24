import {
    Button,
    ClientKeyGate,
    ConfirmDialog,
    ErrorNote,
    errorNote,
    invalidate,
    StickyHeader,
    useActiveWorkspace,
    useLiveItemTarget,
    useResource,
    useSecrecy,
    useSubView,
    useTaskRunner,
    useWorkspacePermissions,
    withSecrecy,
    type ConfirmRequest,
    type ErrorNoteInput,
    type TaskOptions
} from 'deveye-sdk-client';
import type { FeatureViewProps } from '@deveye/types/sdk/client';
import { useEffect, useState } from 'react';

import type { BoardSummary } from '../contracts/domain';
import { manifest } from '../manifest';
import { api } from './api';
import BoardEditor from './BoardEditor';
import BoardGrid from './BoardGrid';
import { duplicateSealed } from './carry';
import { boardTitle, keyOutOfReach, useBoardSeals } from './sealed';
import styles from './style.module.css';

export interface BoardActions {
    duplicate(board: BoardSummary): void;
    remove(board: BoardSummary): void;
}

export const displayTitle = (board: { title: string }): string => board.title.trim() || 'Sans titre';

/** Ce que la zone des opérations dit d'une duplication, la copie d'un grand tableau prenant du temps. */
export const duplicationOf = (board: { id: number; title: string }): TaskOptions<{ board: BoardSummary }> => ({
    feature: manifest.id,
    itemId: board.id,
    key: 'duplicate',
    title: 'Duplication du tableau',
    subject: displayTitle(board),
    done: 'Tableau dupliqué.',
    failed: 'Le tableau n’a pas pu être dupliqué.'
});

/**
 * Les tableaux de l'espace, puis l'éditeur d'un tableau ouvert à la place de la
 * grille. La présence `l1` est le tableau ouvert : c'est ce que la téléportation
 * écrit, et ce qui met les participants d'une même séance au même chemin.
 */
export default function Whiteboard(_props: FeatureViewProps) {
    const permissions = useWorkspacePermissions();
    const workspaceId = useActiveWorkspace()?.id ?? null;
    const [openedId, setOpenedId] = useState<number | null>(null);
    const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
    const [actionError, setActionError] = useState<ErrorNoteInput | null>(null);

    const list = useResource(
        'whiteboard.list',
        () => api.send('whiteboard.list', {}),
        'Les tableaux n’ont pas pu être lus.',
        [workspaceId]
    );
    const boards = list.data?.boards ?? [];
    const { seals, keyStatus } = useBoardSeals(boards);
    const secrecy = useSecrecy();
    const keyState = keyStatus?.state;

    // Session verrouillée, la liste ne rend pas même le titre scellé d'un tableau : elle se relit au déverrouillage.
    const withheld = boards.some((board) => board.sealed !== null && 'locked' in board.sealed);
    useEffect(() => {
        if (withheld && secrecy.unlocked) invalidate('whiteboard.list');
    }, [withheld, secrecy.unlocked]);

    useLiveItemTarget('l1', openedId === null ? null : String(openedId), list.data !== null, (value) => {
        if (value === null) {
            setOpenedId(null);
            return;
        }
        const id = Number(value);
        if (Number.isInteger(id) && boards.some((board) => board.id === id)) setOpenedId(id);
    });
    useSubView(openedId === null ? null : 'board');

    const runTask = useTaskRunner();
    const actions: BoardActions = {
        duplicate(board) {
            setActionError(null);
            const copying =
                board.sealed === null
                    ? runTask(duplicationOf(board), (task) =>
                          api.send('whiteboard.duplicate', { boardId: board.id }, task.sendOptions)
                      )
                    : // Le serveur ne peut pas relire un tableau scellé : la copie se fait ici, et il n'en suit rien.
                      runTask(
                          {
                              ...duplicationOf({ id: board.id, title: boardTitle(board, seals.get(board.id)) }),
                              local: true
                          },
                          async (task) => ({
                              board: await duplicateSealed(board.id, (value) => task.report({ value }))
                          })
                      );
            copying
                .then(({ board: copy }) => {
                    invalidate('whiteboard.list', 'whiteboard.count');
                    setOpenedId(copy.id);
                })
                .catch((e: unknown) => setActionError(errorNote(e, 'Le tableau n’a pas pu être dupliqué.')));
        },
        remove(board) {
            setConfirm({
                title: `Supprimer « ${boardTitle(board, seals.get(board.id))} » ?`,
                description: 'Le dessin et ses images sont effacés pour tous les membres. Cette action est définitive.',
                confirmLabel: 'Supprimer',
                onConfirm: () => {
                    setActionError(null);
                    // Supprimer un tableau scellé demande une session déverrouillée, même à qui ne peut plus l'ouvrir.
                    withSecrecy(() => api.send('whiteboard.remove', { boardId: board.id }))
                        .then(() => invalidate('whiteboard.list', 'whiteboard.count'))
                        .catch((e: unknown) => setActionError(errorNote(e, 'Le tableau n’a pas pu être supprimé.')));
                }
            });
        }
    };

    const opened = openedId === null ? undefined : boards.find((board) => board.id === openedId);
    return (
        <>
            {opened !== undefined && opened.sealed !== null && keyOutOfReach(keyStatus) ? (
                // Ce compte n'a pas la clé de l'espace : l'éditeur s'ouvre de lui-même quand un membre la lui confie.
                <div className={styles.root}>
                    <StickyHeader>
                        <header className={styles.header}>
                            <Button variant='ghost' icon='arrow-left' onClick={() => setOpenedId(null)}>
                                Tableaux
                            </Button>
                        </header>
                    </StickyHeader>
                    <ClientKeyGate manifest={manifest} what='ce tableau'>
                        {null}
                    </ClientKeyGate>
                </div>
            ) : openedId !== null ? (
                <BoardEditor
                    key={openedId}
                    boardId={openedId}
                    board={opened}
                    canWriteRole={permissions.canFeature('whiteboard', 'write', String(openedId))}
                    onBack={() => setOpenedId(null)}
                />
            ) : (
                <BoardGrid
                    boards={boards}
                    seals={seals}
                    keyStatus={keyStatus}
                    canSeal={
                        (list.data?.sealable ?? false) &&
                        secrecy.enabled &&
                        (keyState === 'ready' || keyState === 'locked')
                    }
                    loaded={list.data !== null}
                    usage={list.data?.usage ?? null}
                    canWrite={permissions.canFeature('whiteboard', 'write')}
                    actions={actions}
                    onOpen={setOpenedId}
                    errors={
                        <>
                            <ErrorNote note={list.error} />
                            <ErrorNote note={actionError} />
                        </>
                    }
                />
            )}
            <ConfirmDialog request={confirm} onClose={() => setConfirm(null)} />
        </>
    );
}

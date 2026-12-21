import {
    ActionMenu,
    Button,
    Dialog,
    ErrorNote,
    errorNote,
    formatBytesFr,
    invalidate,
    pickFiles,
    randomUuid,
    SegmentedControl,
    StickyHeader,
    UsageMeter,
    useLiveOutlines,
    withClientKey,
    withSecrecy,
    type ErrorNoteInput
} from 'deveye-sdk-client';
import type { ClientKeyProtection } from '@deveye/types/sdk/client';
import { useEffect, useState, type ReactNode } from 'react';

import { ELEMENT_MAX_CHARS, type BoardSummary } from '../contracts/domain';
import { manifest } from '../manifest';
import { api } from './api';
import { EXCALIDRAW_SOURCE, updatedLabel } from './format';
import { parseExcalidraw, type ImportedBoard } from './importFile';
import { boardTitle, newBoardSeal, sealLabel, type BoardSeal } from './sealed';
import styles from './style.module.css';
import type { BoardActions } from './Whiteboard';

/** À partir d'où l'usage se montre : avant, le quota n'a rien à dire. */
const SHOW_USAGE_AT = 0.8;

/**
 * Les aperçus, relus seulement quand leur version a changé. Celui d'un tableau
 * scellé attend que sa clé soit ouverte : il n'est ni demandé ni retenu avant.
 */
export function usePreviews(
    boards: readonly BoardSummary[],
    seals: ReadonlyMap<number, BoardSeal>
): ReadonlyMap<number, string> {
    const [cache, setCache] = useState(new Map<number, { version: number; dataURL: string }>());
    const stale = boards
        .filter((b) => b.hasPreview && cache.get(b.id)?.version !== b.previewVersion)
        .filter((b) => b.sealed === null || seals.get(b.id)?.state === 'open')
        .map((b) => b.id)
        .slice(0, 50);
    const key = stale.join();
    useEffect(() => {
        if (stale.length === 0) return;
        let alive = true;
        const versions = new Map(boards.map((b) => [b.id, b.previewVersion]));
        void (async () => {
            const { previews, sealed } = await api.send('whiteboard.previews', { boardIds: stale });
            const opened = await Promise.all(
                sealed.map(async ({ boardId, preview }) => {
                    const seal = seals.get(boardId);
                    const dataURL = seal?.state === 'open' ? await seal.codec.openPreview(preview) : null;
                    return dataURL === null ? null : { boardId, dataURL };
                })
            );
            if (!alive) return;
            setCache((prev) => {
                const next = new Map(prev);
                for (const p of [...previews, ...opened]) {
                    if (p !== null) next.set(p.boardId, { version: versions.get(p.boardId) ?? 0, dataURL: p.dataURL });
                }
                return next;
            });
        })().catch(() => undefined);
        return () => {
            alive = false;
        };
        // `key` résume `stale` : relire à chaque rendu redemanderait les mêmes.
    }, [key]);
    return new Map([...cache].map(([id, entry]) => [id, entry.dataURL]));
}

/** Un `.excalidraw` importé en tableau scellé : tout part scellé sous une clé tirée ici. */
async function importSealed(parsed: ImportedBoard): Promise<BoardSummary> {
    const { board, codec } = await withClientKey(manifest, async (tier) => {
        const { key, codec } = await newBoardSeal(tier);
        const elements = (await Promise.all(parsed.elements.map((el) => codec.sealElement(el)))).filter(
            (el) => JSON.stringify(el).length < ELEMENT_MAX_CHARS
        );
        const sealed = { key, title: await codec.sealTitle(parsed.title) };
        const input = { title: '', sealed, elements, filesBytes: parsed.filesBytes, appearance: parsed.appearance };
        const created = await withSecrecy(() => api.send('whiteboard.add', input, { timeoutMs: 60_000 }));
        return { board: created.board, codec };
    });
    if (parsed.files.length === 0) return board;
    // Un siège dans la séance : un compte qui valide chaque action ne redonne pas son mot de passe à chaque image.
    const seat = { boardId: board.id, clientId: randomUuid() };
    await withSecrecy(() => api.send('whiteboard.join', seat));
    try {
        for (const file of parsed.files) {
            const sealed = await codec.sealFile(file);
            if (sealed === null) continue;
            await api.send(
                'whiteboard.fileAdd',
                { boardId: board.id, fileId: sealed.fileId, sealed: sealed.sealed },
                { timeoutMs: 120_000 }
            );
        }
    } finally {
        api.send('whiteboard.leave', seat).catch(() => undefined);
    }
    return board;
}

async function importClear(parsed: ImportedBoard): Promise<BoardSummary> {
    const { board } = await api.send(
        'whiteboard.add',
        {
            title: parsed.title,
            elements: parsed.elements,
            filesBytes: parsed.filesBytes,
            appearance: parsed.appearance
        },
        { timeoutMs: 60_000 }
    );
    for (const file of parsed.files) {
        await api.send(
            'whiteboard.fileAdd',
            { boardId: board.id, fileId: file.id, mimeType: file.mimeType, dataURL: file.dataURL },
            { timeoutMs: 120_000 }
        );
    }
    return board;
}

const SEALED_HINT =
    'Chiffré de bout en bout : le titre, le dessin et les images sont chiffrés par votre navigateur, et le serveur ne peut pas les lire. Le choix est définitif, et un tel tableau ne se partage pas avec un autre espace.';

export default function BoardGrid({
    boards,
    seals,
    protection,
    canSeal,
    loaded,
    usage,
    canWrite,
    actions,
    onOpen,
    errors
}: {
    boards: readonly BoardSummary[];
    seals: ReadonlyMap<number, BoardSeal>;
    /** Qui d'autre pourrait ouvrir un tableau scellé ici, quand l'onglet le sait. */
    protection: ClientKeyProtection | null;
    /** Un tableau chiffré de bout en bout peut naître ici : le serveur le permet, et le compte est chiffré par mot de passe. */
    canSeal: boolean;
    loaded: boolean;
    usage: { used: number; limit: number } | null;
    canWrite: boolean;
    actions: BoardActions;
    onOpen(id: number): void;
    errors: ReactNode;
}) {
    const outlineOf = useLiveOutlines('l1');
    const previews = usePreviews(boards, seals);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<ErrorNoteInput | null>(null);
    const [importing, setImporting] = useState<{ parsed: ImportedBoard; sealed: boolean } | null>(null);

    const create = async (sealed: boolean): Promise<void> => {
        setBusy(true);
        setError(null);
        try {
            const { board } = sealed
                ? await withClientKey(manifest, async (tier) => {
                      const { key, codec } = await newBoardSeal(tier);
                      const input = { title: '', sealed: { key, title: await codec.sealTitle('') } };
                      return withSecrecy(() => api.send('whiteboard.add', input));
                  })
                : await api.send('whiteboard.add', { title: '' });
            invalidate('whiteboard.list', 'whiteboard.count');
            onOpen(board.id);
        } catch (e) {
            setError(errorNote(e, 'Le tableau n’a pas pu être créé.'));
        } finally {
            setBusy(false);
        }
    };

    const importBoard = async (parsed: ImportedBoard, sealed: boolean): Promise<void> => {
        setBusy(true);
        setError(null);
        try {
            const board = await (sealed ? importSealed(parsed) : importClear(parsed));
            invalidate('whiteboard.list', 'whiteboard.count');
            onOpen(board.id);
        } catch (e) {
            setError(errorNote(e, 'Ce fichier n’a pas pu être importé.'));
        } finally {
            setBusy(false);
        }
    };

    const importFile = async (): Promise<void> => {
        const [picked] = await pickFiles({ accept: '.excalidraw,application/json' });
        if (!picked) return;
        setError(null);
        try {
            const parsed = parseExcalidraw(picked.file.name, await picked.file.text());
            // Le choix ne se pose qu'à qui peut chiffrer : sinon le fichier s'importe comme avant.
            if (canSeal) setImporting({ parsed, sealed: false });
            else await importBoard(parsed, false);
        } catch (e) {
            setError(errorNote(e, 'Ce fichier n’a pas pu être importé.'));
        }
    };

    const showUsage = usage !== null && usage.limit > 0 && usage.used >= usage.limit * SHOW_USAGE_AT;
    return (
        <div className={styles.root}>
            <StickyHeader>
                <header className={styles.header}>
                    <div>
                        <h2 className={styles.heading}>Tableau blanc</h2>
                        <p className={styles.subheading}>
                            Des schémas à main levée, dessinés à plusieurs en même temps.
                        </p>
                    </div>
                    {canWrite && (
                        <div className={styles.actions}>
                            <Button variant='secondary' icon='upload' disabled={busy} onClick={() => void importFile()}>
                                Importer
                            </Button>
                            {canSeal && (
                                <Button
                                    variant='secondary'
                                    icon='lock'
                                    disabled={busy}
                                    title={SEALED_HINT}
                                    onClick={() => void create(true)}
                                >
                                    Nouveau tableau chiffré
                                </Button>
                            )}
                            <Button icon='add' disabled={busy} onClick={() => void create(false)}>
                                Nouveau tableau
                            </Button>
                        </div>
                    )}
                </header>
            </StickyHeader>

            {errors}
            <ErrorNote note={error} />
            {showUsage && (
                <UsageMeter
                    used={usage.used}
                    limit={usage.limit}
                    label='Stockage des tableaux'
                    explain='Les images collées dans les tableaux comptent presque seules : un dessin sans image pèse quelques kilo-octets.'
                    format={formatBytesFr}
                />
            )}

            {!loaded ? null : boards.length === 0 ? (
                <div className={styles.emptyState}>
                    <p className={styles.emptyTitle}>Aucun tableau pour l’instant</p>
                    <p className={styles.emptyText}>
                        Un tableau blanc sert à poser une idée en quelques traits : un schéma d’architecture, un
                        parcours, une maquette d’écran. Les membres de l’espace y dessinent en même temps et voient le
                        pointeur des autres.
                    </p>
                    {canWrite ? (
                        <Button icon='add' disabled={busy} onClick={() => void create(false)}>
                            Nouveau tableau
                        </Button>
                    ) : (
                        <p className={styles.emptyText}>
                            Un membre autorisé à modifier le tableau blanc peut en créer un.
                        </p>
                    )}
                </div>
            ) : (
                <ul className={styles.grid}>
                    {boards.map((board) => {
                        const preview = previews.get(board.id);
                        const seal = seals.get(board.id);
                        const title = boardTitle(board, seal);
                        return (
                            <li key={board.id} className={styles.card} {...outlineOf(String(board.id))}>
                                <button type='button' className={styles.cardOpen} onClick={() => onOpen(board.id)}>
                                    <span className={styles.preview}>
                                        {preview ? (
                                            <img
                                                src={preview}
                                                alt=''
                                                className={styles.previewImage}
                                                data-theme={board.theme ?? undefined}
                                            />
                                        ) : (
                                            <span
                                                className={`icon icon-whiteboard ${styles.previewIcon}`}
                                                aria-hidden='true'
                                            />
                                        )}
                                    </span>
                                    <span className={styles.cardTitle}>{title}</span>
                                    {board.sealed !== null && (
                                        <span className={styles.sealedChip}>
                                            <span className='icon icon-lock' aria-hidden='true' />
                                            {seal?.state === 'unreadable'
                                                ? 'Ne s’ouvre pas dans ce navigateur'
                                                : seal?.state === 'open'
                                                  ? sealLabel(protection)
                                                  : 'Chiffré, session verrouillée'}
                                        </span>
                                    )}
                                    <span className={styles.cardMeta}>
                                        {board.foreign ? 'Partagé depuis un autre espace · ' : ''}
                                        {updatedLabel(board.updatedAt)}
                                    </span>
                                </button>
                                {canWrite && (
                                    <div className={styles.cardMenu}>
                                        <ActionMenu
                                            label={`Actions sur « ${title} »`}
                                            items={[
                                                // Le serveur ne peut pas relire un tableau scellé pour le copier.
                                                ...(board.sealed !== null
                                                    ? []
                                                    : [
                                                          {
                                                              label: 'Dupliquer',
                                                              icon: 'copy' as const,
                                                              onSelect: () => actions.duplicate(board)
                                                          }
                                                      ]),
                                                ...(board.foreign
                                                    ? []
                                                    : [
                                                          {
                                                              label: 'Supprimer',
                                                              icon: 'trash',
                                                              danger: true,
                                                              onSelect: () => actions.remove(board)
                                                          }
                                                      ])
                                            ]}
                                        />
                                    </div>
                                )}
                            </li>
                        );
                    })}
                </ul>
            )}

            <Dialog
                open={importing !== null}
                onClose={() => setImporting(null)}
                title='Importer un dessin'
                width={460}
                footer={
                    <>
                        <Button variant='secondary' onClick={() => setImporting(null)}>
                            Annuler
                        </Button>
                        <Button
                            onClick={() => {
                                if (importing === null) return;
                                setImporting(null);
                                void importBoard(importing.parsed, importing.sealed);
                            }}
                        >
                            Importer
                        </Button>
                    </>
                }
            >
                <div className={styles.form}>
                    <div className={styles.field}>
                        <span className={styles.fieldLabel}>Ce tableau sera</span>
                        <SegmentedControl
                            aria-label='Chiffrement du tableau importé'
                            value={importing?.sealed ? 'sealed' : 'clear'}
                            onChange={(value) =>
                                setImporting((current) => current && { ...current, sealed: value === 'sealed' })
                            }
                            options={[
                                { value: 'clear', label: 'Ordinaire' },
                                { value: 'sealed', label: 'Chiffré de bout en bout' }
                            ]}
                        />
                        <span className={styles.fieldHint}>
                            {importing?.sealed
                                ? SEALED_HINT
                                : 'Ordinaire : le tableau se partage avec un autre espace, se copie et se déplace, et le serveur peut le lire.'}
                        </span>
                    </div>
                </div>
            </Dialog>

            <p className={styles.credit}>
                L’éditeur est{' '}
                <a href={EXCALIDRAW_SOURCE} target='_blank' rel='noopener noreferrer' className={styles.creditLink}>
                    Excalidraw
                </a>
                , un logiciel libre sous licence MIT.
            </p>
        </div>
    );
}

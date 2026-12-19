import { useMemo, useState } from 'react';
import { ActionMenu, CountBadge, useDragReorder, useLiveOutlines, type ActionMenuItem } from 'deveye-sdk-client';

import { buildFolderTree, canNest, reorderSiblings, siblingIds, type FolderNode } from './folderTree';
import styles from './style.module.css';

import type { MailFolder } from '../contracts/domain';

/** Ce que le menu ⋯ d'un dossier propose ; l'hôte fait le geste. */
export type FolderAction = 'markAllRead' | 'addChild' | 'rules' | 'rename' | 'delete';

interface FolderTreeProps {
    folders: MailFolder[];
    selectedId: number | null;
    /** Combien de règles rangent dans chaque dossier. */
    ruleCounts: ReadonlyMap<number, number>;
    onSelect: (folder: MailFolder) => void;
    onAction: (folder: MailFolder, action: FolderAction) => void;
    /** L'ordre complet des dossiers après un déplacement entre frères. */
    onReorder: (ids: number[]) => void;
    /** Ranger `folder` dans `parent` sur le serveur de mail, ou le sortir à la racine (`null`). */
    onNest: (folder: MailFolder, parent: MailFolder | null) => void;
    /** Un glissé commence ou finit : l'hôte suspend ses relectures. */
    onDragStateChange: (dragging: boolean) => void;
}

const SPECIAL_ICONS: Record<string, string> = {
    inbox: 'home',
    // `arrow` points right (outgoing) : `arrow-left` here read backwards for "Sent".
    sent: 'arrow',
    drafts: 'edit',
    trash: 'trash',
    junk: 'shield',
    archive: 'archive'
};

/** La cible « racine » d'un dépôt, à côté des identifiants de dossier. */
const ROOT = 'root';

/**
 * Renommer, supprimer et sortir à la racine ne sont offerts qu'à un dossier
 * ordinaire : un dossier à rôle (réception, envoyés, corbeille…) est refusé par
 * le serveur, et un bouton qui ouvre sur un refus est un écran qui ment.
 */
function menuItems(
    folder: MailFolder,
    ruleCount: number,
    onAction: FolderTreeProps['onAction'],
    onNest: FolderTreeProps['onNest']
): ActionMenuItem[] {
    // Les règles trient la boîte de réception : son menu les montre toutes,
    // celui d'un autre dossier celles qui rangent chez lui.
    const rulesLabel =
        folder.specialUse === 'inbox' ? 'Règles de tri' : ruleCount > 0 ? `Règles (${ruleCount})` : 'Règles';
    const items: ActionMenuItem[] = [
        { label: 'Tout marquer comme lu', icon: 'eye-open', onSelect: () => onAction(folder, 'markAllRead') },
        { label: 'Nouveau sous-dossier', icon: 'folder', onSelect: () => onAction(folder, 'addChild') },
        { label: rulesLabel, icon: 'branch', onSelect: () => onAction(folder, 'rules') }
    ];
    if (folder.specialUse === 'other') {
        if (folder.parentId !== null) {
            items.push({ label: 'Mettre à la racine', icon: 'move-to-left', onSelect: () => onNest(folder, null) });
        }
        items.push(
            { label: 'Renommer', icon: 'edit', onSelect: () => onAction(folder, 'rename') },
            { label: 'Supprimer', icon: 'trash', danger: true, onSelect: () => onAction(folder, 'delete') }
        );
    }
    return items;
}

/**
 * L'arbre des dossiers d'une boîte. Le glisser-déposer y fait deux choses que
 * l'écran distingue : la barre entre deux frères change l'ordre d'affichage,
 * propre à DevEye ; un dossier déposé SUR un autre y est rangé, sur le serveur
 * de mail. Un interstice ne change jamais de parent, pour qu'un geste d'ordre
 * ne déplace rien sur le serveur.
 */
export function FolderTree({
    folders,
    selectedId,
    ruleCounts,
    onSelect,
    onAction,
    onReorder,
    onNest,
    onDragStateChange
}: FolderTreeProps) {
    // Quelqu'un est dans l'un de ces dossiers : sa couleur sur la ligne. La
    // forme liste évite d'extraire un composant par ligne juste pour un hook.
    const outlineOf = useLiveOutlines('l2');
    const tree = useMemo(() => buildFolderTree(folders), [folders]);
    const [collapsed, setCollapsed] = useState<ReadonlySet<number>>(new Set());
    /**
     * Le dossier dont la poignée vient d'être saisie : ses frères sont les
     * seules lignes entre lesquelles la barre se pose. Posé dès la pression,
     * avant que le geste ne devienne un glissé.
     */
    const [grabbedId, setGrabbedId] = useState<number | null>(null);
    const grabbedSiblings = grabbedId === null ? [] : siblingIds(folders, grabbedId);

    const drag = useDragReorder<HTMLDivElement, HTMLDivElement>({
        ids: grabbedSiblings,
        rowSelector: `[data-folder-node][data-siblings="${grabbedSiblings[0] ?? ''}"]`,
        onReorder: (ids) => onReorder(reorderSiblings(folders, ids as number[])),
        onDragStateChange,
        into: {
            selector: '[data-folder-drop]',
            accepts: (draggedId, targetId) =>
                canNest(folders, Number(draggedId), targetId === ROOT ? null : Number(targetId)),
            onDrop: (draggedId, targetId) => {
                const folder = folders.find((f) => f.id === Number(draggedId));
                const parent = targetId === ROOT ? null : (folders.find((f) => f.id === Number(targetId)) ?? null);
                if (folder && (targetId === ROOT || parent)) onNest(folder, parent);
            }
        }
    });

    function toggle(id: number): void {
        setCollapsed((prev) => {
            const next = new Set(prev);
            if (!next.delete(id)) next.add(id);
            return next;
        });
    }

    /** `group` nomme le groupe de frères par son premier dossier : c'est ce que vise la barre. */
    function renderNode({ folder, children }: FolderNode, depth: number, group: number) {
        const open = !collapsed.has(folder.id);
        const ruleCount = ruleCounts.get(folder.id) ?? 0;
        const ruleNote = ruleCount > 1 ? `${ruleCount} règles rangent ici` : 'Une règle range ici';
        return (
            <div key={folder.id} className={styles.folderNode} data-folder-node data-siblings={group}>
                <div
                    className={`${styles.folderItem} ${drag.draggingId === folder.id ? styles.folderItemDragging : ''}`}
                    style={{ '--folder-depth': depth } as React.CSSProperties}
                    data-folder-drop
                    data-drop-id={folder.id}
                    {...outlineOf(String(folder.id))}
                >
                    <span
                        className={`icon icon-drag ${styles.folderGrip}`}
                        aria-hidden='true'
                        onPointerDown={(e) => {
                            setGrabbedId(folder.id);
                            drag.onGripPointerDown(e, folder.id);
                        }}
                    />
                    {children.length > 0 ? (
                        <button
                            type='button'
                            className={styles.folderToggle}
                            aria-expanded={open}
                            aria-label={open ? `Replier « ${folder.name} »` : `Déplier « ${folder.name} »`}
                            onClick={() => toggle(folder.id)}
                        >
                            <span className={`icon icon-${open ? 'chevron-down' : 'chevron'}`} />
                        </button>
                    ) : (
                        <span className={styles.folderToggle} aria-hidden='true' />
                    )}
                    <button
                        type='button'
                        className={`${styles.folderRow} ${selectedId === folder.id ? styles.folderRowSelected : ''}`}
                        onClick={() => onSelect(folder)}
                    >
                        <span className={`icon icon-${SPECIAL_ICONS[folder.specialUse] ?? 'folder'}`} />
                        <span className={styles.folderName}>{folder.name}</span>
                        {ruleCount > 0 && (
                            <span
                                className={`icon icon-branch ${styles.folderRuleMark}`}
                                role='img'
                                title={ruleNote}
                                aria-label={ruleNote}
                            />
                        )}
                        {folder.unreadCount > 0 && (
                            <CountBadge
                                count={folder.unreadCount}
                                aria-label={`${folder.unreadCount} non lu${folder.unreadCount > 1 ? 's' : ''}`}
                            />
                        )}
                    </button>
                    <ActionMenu
                        className={styles.folderMenu}
                        label={`Actions sur « ${folder.name} »`}
                        items={menuItems(folder, ruleCount, onAction, onNest)}
                    />
                </div>
                {children.length > 0 && open && (
                    <div className={styles.folderChildren}>
                        {children.map((child) => renderNode(child, depth + 1, children[0].folder.id))}
                    </div>
                )}
            </div>
        );
    }

    // La bande de sortie n'existe que pendant le glissé d'un sous-dossier, et
    // en bas : apparue au-dessus, elle ferait descendre les lignes sous le
    // pointeur au moment où le geste commence.
    const dragged = folders.find((f) => f.id === drag.draggingId) ?? null;
    const canLeave = dragged !== null && canNest(folders, dragged.id, null);

    return (
        <div className={styles.folderTree} ref={drag.listRef}>
            {tree.map((node) => renderNode(node, 0, tree[0].folder.id))}
            {canLeave && (
                <div className={styles.folderRootDrop} data-folder-drop data-drop-id={ROOT}>
                    Sortir à la racine
                </div>
            )}
            <div ref={drag.barRef} className={styles.folderDropBar} aria-hidden='true' />
        </div>
    );
}

export default FolderTree;

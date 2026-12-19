import { useMemo, useState } from 'react';
import { ActionMenu, CountBadge, useLiveOutlines, type ActionMenuItem } from 'deveye-sdk-client';

import { buildFolderTree, type FolderNode } from './folderTree';
import styles from './style.module.css';

import type { MailFolder } from '../contracts/domain';

/** Ce que le menu ⋯ d'un dossier propose ; l'hôte fait le geste. */
export type FolderAction = 'markAllRead' | 'addChild' | 'rules' | 'move' | 'moveToRoot' | 'rename' | 'delete';

interface FolderTreeProps {
    folders: MailFolder[];
    selectedId: number | null;
    /** Combien de règles rangent dans chaque dossier. */
    ruleCounts: ReadonlyMap<number, number>;
    onSelect: (folder: MailFolder) => void;
    onAction: (folder: MailFolder, action: FolderAction) => void;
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

/**
 * Ranger ailleurs, renommer et supprimer ne sont offerts qu'à un dossier
 * ordinaire : un dossier à rôle (réception, envoyés, corbeille…) est refusé par
 * le serveur, et un bouton qui ouvre sur un refus est un écran qui ment.
 */
function menuItems(folder: MailFolder, ruleCount: number, onAction: FolderTreeProps['onAction']): ActionMenuItem[] {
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
        items.push({ label: 'Ranger dans…', icon: 'move-to-right', onSelect: () => onAction(folder, 'move') });
        if (folder.parentId !== null) {
            items.push({
                label: 'Mettre à la racine',
                icon: 'move-to-left',
                onSelect: () => onAction(folder, 'moveToRoot')
            });
        }
        items.push(
            { label: 'Renommer', icon: 'edit', onSelect: () => onAction(folder, 'rename') },
            { label: 'Supprimer', icon: 'trash', danger: true, onSelect: () => onAction(folder, 'delete') }
        );
    }
    return items;
}

/** L'arbre des dossiers d'une boîte : sous-dossiers décalés et repliables. */
export function FolderTree({ folders, selectedId, ruleCounts, onSelect, onAction }: FolderTreeProps) {
    // Quelqu'un est dans l'un de ces dossiers : sa couleur sur la ligne. La
    // forme liste évite d'extraire un composant par ligne juste pour un hook.
    const outlineOf = useLiveOutlines('l2');
    const tree = useMemo(() => buildFolderTree(folders), [folders]);
    // La place du chevron aligne les noms d'une boîte qui a des sous-dossiers.
    // Sans eux, elle ne serait qu'une marge devant chaque dossier.
    const nested = tree.some((node) => node.children.length > 0);
    const [collapsed, setCollapsed] = useState<ReadonlySet<number>>(new Set());

    function toggle(id: number): void {
        setCollapsed((prev) => {
            const next = new Set(prev);
            if (!next.delete(id)) next.add(id);
            return next;
        });
    }

    function renderNode({ folder, children }: FolderNode, depth: number) {
        const open = !collapsed.has(folder.id);
        const ruleCount = ruleCounts.get(folder.id) ?? 0;
        const ruleNote = ruleCount > 1 ? `${ruleCount} règles rangent ici` : 'Une règle range ici';
        return (
            <div key={folder.id} className={styles.folderNode}>
                <div
                    className={styles.folderItem}
                    style={{ '--folder-depth': depth } as React.CSSProperties}
                    {...outlineOf(String(folder.id))}
                >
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
                        nested && <span className={styles.folderToggle} aria-hidden='true' />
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
                        items={menuItems(folder, ruleCount, onAction)}
                    />
                </div>
                {children.length > 0 && open && (
                    <div className={styles.folderChildren}>{children.map((child) => renderNode(child, depth + 1))}</div>
                )}
            </div>
        );
    }

    return <div className={styles.folderTree}>{tree.map((node) => renderNode(node, 0))}</div>;
}

export default FolderTree;

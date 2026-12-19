import type { MailFolder } from '../contracts/domain';

/**
 * L'arbre des dossiers d'une boîte, lu de la liste plate que le serveur rend.
 * L'ordre des frères est celui de la liste ; un dossier dont le parent n'y est
 * pas (un conteneur que le serveur de mail ne laisse pas ouvrir) est à la racine.
 */

export interface FolderNode {
    folder: MailFolder;
    children: FolderNode[];
}

export function buildFolderTree(folders: readonly MailFolder[]): FolderNode[] {
    const nodes = new Map<number, FolderNode>(folders.map((folder) => [folder.id, { folder, children: [] }]));
    const roots: FolderNode[] = [];
    for (const folder of folders) {
        const node = nodes.get(folder.id);
        if (!node) continue;
        const parent = folder.parentId === null ? undefined : nodes.get(folder.parentId);
        // Un dossier ne peut pas se contenir : une boucle dans les parents le
        // ferait disparaître de l'écran avec tout ce qu'il porte.
        if (parent && !isWithin(folders, parent.folder.id, folder.id)) parent.children.push(node);
        else roots.push(node);
    }
    return roots;
}

/** Le dossier `id` est-il `ancestorId`, ou rangé quelque part sous lui ? */
function isWithin(folders: readonly MailFolder[], id: number, ancestorId: number): boolean {
    const parentOf = new Map(folders.map((f) => [f.id, f.parentId]));
    let current: number | null = id;
    for (let hops = 0; current !== null && hops <= folders.length; hops++) {
        if (current === ancestorId) return true;
        current = parentOf.get(current) ?? null;
    }
    return false;
}

/** Les identifiants en profondeur, chaque dossier suivi des siens : l'ordre que `mail.folderReorder` attend. */
export function depthFirstIds(nodes: readonly FolderNode[]): number[] {
    return nodes.flatMap((node) => [node.folder.id, ...depthFirstIds(node.children)]);
}

/** Le groupe de frères qui contient `id`, dans l'arbre. */
function siblingsOf(nodes: FolderNode[], id: number): FolderNode[] | null {
    if (nodes.some((node) => node.folder.id === id)) return nodes;
    for (const node of nodes) {
        const found = siblingsOf(node.children, id);
        if (found) return found;
    }
    return null;
}

/** Les frères de `id`, lui compris, dans l'ordre affiché. */
export function siblingIds(folders: readonly MailFolder[], id: number): number[] {
    return (siblingsOf(buildFolderTree(folders), id) ?? []).map((node) => node.folder.id);
}

/**
 * L'ordre complet des dossiers une fois un groupe de frères rangé comme
 * `siblings`. Les autres groupes ne bougent pas, et chaque dossier garde les
 * siens derrière lui.
 */
export function reorderSiblings(folders: readonly MailFolder[], siblings: readonly number[]): number[] {
    const tree = buildFolderTree(folders);
    const group = siblings.length > 0 ? siblingsOf(tree, siblings[0]) : null;
    if (group) {
        const rank = new Map(siblings.map((id, index) => [id, index]));
        group.sort((a, b) => (rank.get(a.folder.id) ?? 0) - (rank.get(b.folder.id) ?? 0));
    }
    return depthFirstIds(tree);
}

/**
 * `id` peut-il être rangé dans `targetId`, ou sorti à la racine (`null`) ? Un
 * dossier à rôle (réception, envoyés…) ne se range pas, le serveur de mail le
 * refuserait ; il peut en revanche recevoir.
 */
export function canNest(folders: readonly MailFolder[], id: number, targetId: number | null): boolean {
    const folder = folders.find((f) => f.id === id);
    if (!folder || folder.specialUse !== 'other') return false;
    if (targetId === null) return folder.parentId !== null;
    if (!folders.some((f) => f.id === targetId)) return false;
    return folder.parentId !== targetId && !isWithin(folders, targetId, id);
}

/** Le chemin d'un dossier tel qu'on le lit : « Clients / Dupont ». */
export function folderPathLabel(folders: readonly MailFolder[], id: number): string {
    const byId = new Map(folders.map((f) => [f.id, f]));
    const names: string[] = [];
    let current = byId.get(id);
    for (let hops = 0; current && hops <= folders.length; hops++) {
        names.unshift(current.name);
        current = current.parentId === null ? undefined : byId.get(current.parentId);
    }
    return names.join(' / ');
}

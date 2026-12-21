import { NameBook } from '@deveye/types/sdk';

import type { Queryable } from '@/db/pool';

export interface OwnedWorkspace {
    id: number;
    kind: 'personal' | 'shared';
    name: string;
    /** Son dossier dans l'archive. */
    folder: string;
}

/**
 * Les espaces qu'un compte possède, le personnel d'abord, chacun avec le
 * dossier que l'archive lui donne. Deux espaces du même nom se départagent par
 * cet ordre : qui nomme un fichier de l'archive hors d'elle passe par ici.
 */
export async function ownedWorkspaces(
    q: Queryable,
    userId: number,
    names: NameBook = new NameBook()
): Promise<OwnedWorkspace[]> {
    const r = await q.query<{ id: number; kind: 'personal' | 'shared'; name: string }>(
        "SELECT id, kind, name FROM workspaces WHERE owner_user_id = ? ORDER BY kind = 'shared', id",
        [userId]
    );
    return r.rows.map((w) => ({ ...w, id: Number(w.id), folder: names.take(`Espaces/${w.name}`) }));
}

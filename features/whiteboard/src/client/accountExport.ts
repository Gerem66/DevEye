import type { ClientAccountExportContext } from '@deveye/types/sdk/client';

import { boardFileStem, draftFile } from '../contracts/excalidrawFile';
import { openSealedBoard } from '../contracts/transfer';
import { codecUnder, portOf } from './carry';

/**
 * Les tableaux scellés du titulaire, que l'archive du serveur ne fait que
 * citer : ce navigateur les ouvre et écrit leur `.excalidraw` à côté de ceux
 * des tableaux ordinaires. L'id suit toujours le titre : `tableaux.json` ne
 * connaît un tableau scellé que par lui.
 */
export async function exportSealedBoards(ctx: ClientAccountExportContext): Promise<void> {
    let missed = 0;
    let unread = 0;
    for (const workspace of ctx.workspaces) {
        const port = portOf({ instanceId: null, workspaceId: workspace.id }, ctx.unlocked);
        const listed = await port.list().catch(() => null);
        if (listed === null) {
            unread += 1;
            continue;
        }
        const boards = listed.boards.filter((board) => board.sealed !== null && !board.foreign);
        if (boards.length === 0) continue;
        const opener = await workspace.opener().catch(() => null);
        if (opener === null) {
            missed += boards.length;
            continue;
        }
        for (const board of boards) {
            try {
                const source = await openSealedBoard(port, board.id, codecUnder(opener), { preview: false });
                try {
                    await workspace.file(
                        `${boardFileStem(source.draft.title)} (${board.id}).excalidraw`,
                        draftFile(source.draft, board.createdAt * 1000, ctx.includes('images')),
                        { mtime: board.updatedAt }
                    );
                } finally {
                    await source.leave();
                }
            } catch {
                missed += 1;
            }
        }
    }
    const lacks = [
        ...(missed > 0 ? [`${missed} tableau(x) chiffré(s) de bout en bout n’ont pas pu être écrits`] : []),
        ...(unread > 0 ? [`${unread} espace(s) n’ont pas pu être lus`] : [])
    ];
    if (lacks.length > 0) throw new Error(lacks.join(', '));
}

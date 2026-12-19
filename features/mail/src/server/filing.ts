import type { MailFolderRow } from '../contracts/domain';

import type { MailRepo } from './repo';

/**
 * Fait suivre au cache un déplacement que le serveur de mail vient de faire.
 * Un message dont le serveur a dit l'UID d'arrivée garde sa ligne, donc son
 * corps en cache, sous son nouveau dossier. Les autres quittent le dossier de
 * départ : la relève du dossier d'arrivée les ramène. Rend le nombre de ces
 * derniers, pour que l'appelant sache s'il doit relever.
 */
export async function moveCached(
    repo: MailRepo,
    from: MailFolderRow,
    to: MailFolderRow,
    uids: readonly number[],
    uidMap: ReadonlyMap<number, number> | null
): Promise<number> {
    const rows = await repo.messages.listByFolderUids(from.id, [...uids]);
    const followed = rows.flatMap((row) => {
        const uid = uidMap?.get(row.uid);
        return uid === undefined ? [] : [{ id: row.id, uid }];
    });
    // Une relève du dossier d'arrivée a pu passer entre le déplacement et ici,
    // et poser ces UID : sa ligne cède la place à celle qui porte le corps.
    await repo.messages.deleteByFolderUids(
        to.id,
        followed.map((row) => row.uid)
    );
    for (const row of followed) await repo.messages.moveFolder(row.id, to.id, row.uid);
    const kept = new Set(followed.map((row) => row.id));
    const left = rows.filter((row) => !kept.has(row.id)).map((row) => row.uid);
    await repo.messages.deleteByFolderUids(from.id, left);
    return left.length;
}

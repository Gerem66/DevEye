import type { z } from 'zod';

import type { whiteboardFiles, whiteboardRekey, whiteboardRekeyBegin } from './commands';
import type { SceneElement } from './domain';
import type { SealedBoardCodec } from './sealedBoard';

type In<C extends { input: z.ZodType }> = z.input<C['input']>;
type Out<C extends { output: z.ZodType }> = z.output<C['output']>;

/** Les commandes du renouvellement, depuis un siège de la séance du tableau. */
export interface RekeyPort {
    begin(): Promise<Out<typeof whiteboardRekeyBegin>>;
    files(fileIds: string[]): Promise<Out<typeof whiteboardFiles>>;
    file(image: { fileId: string; sealed: string }): Promise<unknown>;
    commit(input: Omit<In<typeof whiteboardRekey>, 'boardId' | 'clientId'>): Promise<Out<typeof whiteboardRekey>>;
}

/**
 * `done` : la clé neuve est posée, voici sa cellule, son rang et son codec.
 * `fresh` : il n'y avait rien à renouveler, ou un autre vient de le faire.
 * `busy` : un autre navigateur s'en occupe, jusqu'à `until` au plus (ms).
 */
export type RekeyOutcome =
    | { state: 'done'; key: string; kid: number; codec: SealedBoardCodec }
    | { state: 'fresh' }
    | { state: 'busy'; until: number };

/** Ce qu'une réponse de `whiteboard.files` porte d'identifiants au plus. */
const FILES_PER_CALL = 500;

/**
 * Tire une clé neuve à un tableau scellé, et rescelle sous elle tout ce que
 * l'ancienne ouvrait : chaque élément, les images que le dessin montre, le
 * titre et l'aperçu. Une enveloppe que l'ancienne clé n'ouvre pas reste telle
 * quelle : personne ne la lisait déjà. `open` lève quand les clés de ce
 * navigateur n'ouvrent pas celle du tableau : rien n'est alors posé.
 */
export async function rekeyBoard(
    port: RekeyPort,
    open: (cell: string) => Promise<SealedBoardCodec>,
    draw: () => Promise<{ key: string; codec: SealedBoardCodec }>
): Promise<RekeyOutcome> {
    const turn = await port.begin();
    if (turn.state !== 'open') return turn;
    const old = await open(turn.key);
    const next = await draw();

    const stored = new Set(turn.fileIds);
    const shown = new Set<string>();
    const elements: SceneElement[] = [];
    for (const envelope of turn.elements) {
        const el = await old.openElement(envelope);
        if (el === null) {
            elements.push(envelope);
            continue;
        }
        if (!el.isDeleted && typeof envelope.fileId === 'string' && stored.has(envelope.fileId)) {
            shown.add(envelope.fileId);
        }
        elements.push(await next.codec.sealElement(el));
    }

    // Deux onglets qui ont collé la même image l'ont rangée sous deux pseudonymes : elle ne repart qu'une fois.
    const sent = new Set<string>();
    let pending = [...shown];
    while (pending.length > 0) {
        const asked = pending.slice(0, FILES_PER_CALL);
        const res = await port.files(asked);
        for (const file of res.sealed) {
            const image = await old.openFile(file);
            if (image === null || sent.has(image.id)) continue;
            const sealed = await next.codec.sealFile(image);
            if (sealed === null) continue;
            await port.file(sealed);
            sent.add(image.id);
        }
        // Une réponse qui ne rend rien de ce qu'elle remet à plus tard ne finirait jamais.
        if (res.more.length >= asked.length) break;
        pending = [...res.more, ...pending.slice(FILES_PER_CALL)];
    }

    const title = await next.codec.sealTitle((await old.openTitle(turn.title)) ?? '');
    const shownPreview = turn.preview === null ? null : await old.openPreview(turn.preview);
    const { kid } = await port.commit({
        key: next.key,
        title,
        ...(shownPreview === null ? {} : { preview: await next.codec.sealPreview(shownPreview) }),
        elements
    });
    return { state: 'done', key: next.key, kid, codec: next.codec };
}

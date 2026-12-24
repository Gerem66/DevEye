import type { z } from 'zod';

import type {
    whiteboardAdd,
    whiteboardFileAdd,
    whiteboardFiles,
    whiteboardJoin,
    whiteboardLeave,
    whiteboardList,
    whiteboardPreviews,
    whiteboardRemove,
    whiteboardSetPreview
} from './commands';
import {
    ELEMENT_MAX_CHARS,
    type BoardAppearance,
    type BoardSummary,
    type SceneElement,
    type WhiteboardFileMime
} from './domain';
import type { SealedBoardCodec } from './sealedBoard';

type In<C extends { input: z.ZodType }> = z.input<C['input']>;
type Out<C extends { output: z.ZodType }> = z.output<C['output']>;

/**
 * Les commandes du module vers un espace : celui du tableau qu'on lit, ou celui
 * où on l'écrit, qui peut être sur une autre instance.
 */
export interface BoardPort {
    list(): Promise<Out<typeof whiteboardList>>;
    add(input: In<typeof whiteboardAdd>): Promise<Out<typeof whiteboardAdd>>;
    join(input: In<typeof whiteboardJoin>): Promise<Out<typeof whiteboardJoin>>;
    leave(input: In<typeof whiteboardLeave>): Promise<unknown>;
    files(input: In<typeof whiteboardFiles>): Promise<Out<typeof whiteboardFiles>>;
    fileAdd(input: In<typeof whiteboardFileAdd>): Promise<unknown>;
    previews(input: In<typeof whiteboardPreviews>): Promise<Out<typeof whiteboardPreviews>>;
    setPreview(input: In<typeof whiteboardSetPreview>): Promise<unknown>;
    remove(input: In<typeof whiteboardRemove>): Promise<unknown>;
    /** Rejoue après l'invite du mot de passe de cet espace, quand il a répondu `locked`. */
    unlocked<T>(run: () => Promise<T>): Promise<T>;
    /** L'identifiant d'un siège dans une séance. */
    seat(): string;
}

export interface DraftFile {
    id: string;
    mimeType: WhiteboardFileMime;
    dataURL: string;
}

/** Un tableau en clair, dans le navigateur, le temps d'être écrit ailleurs. */
export interface BoardDraft {
    title: string;
    elements: SceneElement[];
    appearance: BoardAppearance;
    fileCount: number;
    /** Ce que les images pèseront, quand on le sait : l'arrivée refuse avant le premier envoi. */
    filesBytes?: number;
    /** Une à la fois : aucune n'attend en mémoire que les autres soient passées. */
    files(): AsyncIterable<DraftFile>;
    /** La vignette de la liste, quand on l'a : sans elle, la carte attend le premier trait. */
    preview: string | null;
}

/** Un refus que l'écran montre tel quel : `errorNote` lit le code sur la forme et garde la phrase. */
export class TransferRefused extends Error {
    readonly code = 'conflict';
}

export const UNOPENED = 'Ce tableau ne s’ouvre pas avec les clés de ce navigateur : rien n’a été écrit.';

/** Ce qu'une réponse de `whiteboard.files` porte d'identifiants au plus. */
const FILES_PER_CALL = 500;

/**
 * Lit un tableau scellé sous sa clé, depuis un siège de sa séance : ce qu'elle
 * tient, y compris ce qui n'est pas encore écrit en base. Le siège se rend par
 * `leave`, une fois les images lues. Un élément qui ne s'ouvre pas arrête
 * tout : un tableau porté à moitié passerait pour entier. `preview: false`
 * pour qui n'a que faire de la vignette : elle n'est pas demandée.
 */
export async function openSealedBoard(
    port: BoardPort,
    boardId: number,
    codecOf: (key: string) => Promise<SealedBoardCodec>,
    opts: { preview?: boolean } = {}
): Promise<{ draft: BoardDraft; leave(): Promise<void> }> {
    const seat = { boardId, clientId: port.seat() };
    const joined = await port.unlocked(() => port.join(seat));
    const leave = (): Promise<void> =>
        port.leave(seat).then(
            () => undefined,
            () => undefined
        );
    try {
        if (joined.sealed === null) throw new TransferRefused('Ce tableau n’est pas chiffré de bout en bout.');
        const codec = await codecOf(joined.sealed.key).catch(() => {
            throw new TransferRefused(UNOPENED);
        });
        const elements: SceneElement[] = [];
        for (const envelope of joined.elements) {
            if (envelope.isDeleted) continue;
            const el = await codec.openElement(envelope);
            if (el === null) throw new TransferRefused(UNOPENED);
            elements.push(el);
        }
        const stored = new Set(joined.fileIds);
        const aliases = [
            ...new Set(elements.flatMap((el) => (typeof el.fileId === 'string' ? [codec.aliasOf(el.fileId)] : [])))
        ].filter((alias) => stored.has(alias));
        const preview =
            opts.preview === false
                ? null
                : await port.previews({ boardIds: [boardId] }).then(
                      ({ sealed }) => (sealed[0] ? codec.openPreview(sealed[0].preview) : null),
                      () => null
                  );
        return {
            leave,
            draft: {
                title: (await codec.openTitle(joined.sealed.title)) ?? '',
                elements,
                appearance: joined.appearance,
                fileCount: aliases.length,
                preview,
                async *files() {
                    let pending = aliases;
                    while (pending.length > 0) {
                        const asked = pending.slice(0, FILES_PER_CALL);
                        const res = await port.files({ boardId, fileIds: asked });
                        for (const file of res.sealed) {
                            const image = await codec.openFile(file);
                            if (image !== null) yield image;
                        }
                        // Une réponse qui ne rend rien de ce qu'elle remet à plus tard ne finirait jamais.
                        if (res.more.length >= asked.length) return;
                        pending = [...res.more, ...pending.slice(FILES_PER_CALL)];
                    }
                }
            }
        };
    } catch (e) {
        await leave();
        throw e;
    }
}

/**
 * Écrit un tableau dans l'espace de `port` : scellé sous une clé neuve quand
 * `seal` en tire une, ordinaire sinon. Un tableau écrit à moitié est retiré.
 */
export async function writeBoard(
    port: BoardPort,
    draft: BoardDraft,
    seal: (() => Promise<{ key: string; codec: SealedBoardCodec }>) | null,
    hooks: { signal?: AbortSignal; report?(value: number): void } = {}
): Promise<BoardSummary> {
    const sealed = seal === null ? null : await seal();
    const common = { filesBytes: draft.filesBytes, appearance: draft.appearance };
    const input =
        sealed === null
            ? { ...common, title: draft.title, elements: draft.elements }
            : {
                  ...common,
                  title: '',
                  sealed: { key: sealed.key, title: await sealed.codec.sealTitle(draft.title) },
                  elements: (await Promise.all(draft.elements.map((el) => sealed.codec.sealElement(el)))).filter(
                      (el) => JSON.stringify(el).length < ELEMENT_MAX_CHARS
                  )
              };
    hooks.signal?.throwIfAborted();
    const { board } = await port.unlocked(() => port.add(input));
    if (draft.fileCount === 0 && draft.preview === null) return board;
    // Le rang sous lequel la clé du tableau vient de naître : ce qui s'écrit scellé le porte.
    const kid = board.sealed !== null && 'kid' in board.sealed ? board.sealed.kid : undefined;
    // Un siège dans la séance : un compte qui valide chaque action ne redonne pas son mot de passe à chaque image.
    const seat = sealed === null ? null : { boardId: board.id, clientId: port.seat() };
    try {
        if (seat !== null) await port.unlocked(() => port.join(seat));
        let sent = 0;
        for await (const file of draft.files()) {
            hooks.signal?.throwIfAborted();
            const image =
                sealed === null
                    ? { fileId: file.id, mimeType: file.mimeType, dataURL: file.dataURL }
                    : await sealed.codec.sealFile(file);
            if (image !== null) await port.fileAdd({ boardId: board.id, ...image, kid });
            sent += 1;
            hooks.report?.(sent / draft.fileCount);
        }
        if (draft.preview !== null) {
            const preview =
                sealed === null
                    ? { dataURL: draft.preview }
                    : { sealed: await sealed.codec.sealPreview(draft.preview) };
            // Une vignette refusée n'arrête rien : le premier trait la refait.
            await port.setPreview({ boardId: board.id, ...preview, kid }).catch(() => undefined);
        }
    } catch (e) {
        await port.unlocked(() => port.remove({ boardId: board.id })).catch(() => undefined);
        throw e;
    } finally {
        if (seat !== null) port.leave(seat).catch(() => undefined);
    }
    return board;
}

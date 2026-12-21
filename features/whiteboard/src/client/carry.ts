import type { ClientCipher, ItemCarryContext } from '@deveye/types/sdk/client';
import { openItemKey, randomUuid, withClientKey, withSecrecy } from 'deveye-sdk-client';

import { BOARD_KEY_CELL, type BoardSummary } from '../contracts/domain';
import { sealedBoardCodec } from '../contracts/sealedBoard';
import { openSealedBoard, TransferRefused, writeBoard, type BoardDraft, type BoardPort } from '../contracts/transfer';
import { manifest } from '../manifest';
import { api } from './api';
import type { ImportedBoard } from './importFile';
import { aliasId, newBoardSeal } from './sealed';

type Target = ItemCarryContext['to'];

const SLOW = { timeoutMs: 120_000 };

/** Les commandes vers `to`, ou vers l'espace actif. `unlocked` rouvre la session, qu'un tableau scellé exige. */
export function portOf(to: Target | null, unlocked: BoardPort['unlocked']): BoardPort {
    const common = { unlocked, seat: randomUuid };
    if (to === null) {
        return {
            ...common,
            list: () => api.send('whiteboard.list', {}),
            add: (input) => api.send('whiteboard.add', input, { timeoutMs: 60_000 }),
            join: (input) => api.send('whiteboard.join', input, { timeoutMs: 30_000 }),
            leave: (input) => api.send('whiteboard.leave', input),
            files: (input) => api.send('whiteboard.files', input, SLOW),
            fileAdd: (input) => api.send('whiteboard.fileAdd', input, SLOW),
            previews: (input) => api.send('whiteboard.previews', input),
            setPreview: (input) => api.send('whiteboard.setPreview', input),
            remove: (input) => api.send('whiteboard.remove', input)
        };
    }
    return {
        ...common,
        list: () => api.sendTo(to, 'whiteboard.list', {}),
        add: (input) => api.sendTo(to, 'whiteboard.add', input, { timeoutMs: 60_000 }),
        join: (input) => api.sendTo(to, 'whiteboard.join', input, { timeoutMs: 30_000 }),
        leave: (input) => api.sendTo(to, 'whiteboard.leave', input),
        files: (input) => api.sendTo(to, 'whiteboard.files', input, SLOW),
        fileAdd: (input) => api.sendTo(to, 'whiteboard.fileAdd', input, SLOW),
        previews: (input) => api.sendTo(to, 'whiteboard.previews', input),
        setPreview: (input) => api.sendTo(to, 'whiteboard.setPreview', input),
        remove: (input) => api.sendTo(to, 'whiteboard.remove', input)
    };
}

const here = portOf(null, withSecrecy);
/** Pour un tableau ordinaire : rien n'y répond `locked`, et la session n'a pas à être tenue. */
const plain = portOf(null, (run) => run());

export const codecUnder =
    (tier: Pick<ClientCipher, 'open'>) =>
    async (key: string): ReturnType<Parameters<typeof openSealedBoard>[2]> =>
        sealedBoardCodec(await openItemKey(tier, BOARD_KEY_CELL, key), aliasId);

function draftOf(parsed: ImportedBoard): BoardDraft {
    return {
        title: parsed.title,
        elements: parsed.elements,
        appearance: parsed.appearance,
        fileCount: parsed.files.length,
        filesBytes: parsed.filesBytes,
        preview: null,
        async *files() {
            yield* parsed.files;
        }
    };
}

/** Un `.excalidraw` importé dans l'espace actif. Scellé, tout part sous une clé tirée ici. */
export function importBoard(parsed: ImportedBoard, sealed: boolean): Promise<BoardSummary> {
    const draft = draftOf(parsed);
    if (!sealed) return writeBoard(plain, draft, null);
    return withClientKey(manifest, (tier) => writeBoard(here, draft, () => newBoardSeal(tier)));
}

/** Le double d'un tableau scellé, dans son espace : rouvert ici, rescellé sous une clé neuve. */
export async function duplicateSealed(boardId: number, report: (value: number) => void): Promise<BoardSummary> {
    return withClientKey(manifest, async (tier) => {
        const source = await openSealedBoard(here, boardId, codecUnder(tier));
        try {
            const draft = { ...source.draft, title: `${source.draft.title.trim() || 'Sans titre'} (copie)` };
            return await writeBoard(here, draft, () => newBoardSeal(tier), { report });
        } finally {
            await source.leave();
        }
    });
}

const FORBIDDEN_THERE =
    'Les tableaux chiffrés de bout en bout sont désactivés là-bas : la copie y serait lisible par son serveur. Exportez le tableau en .excalidraw, puis importez-le là-bas.';
const ESCROWED_THERE =
    'Le compte d’arrivée n’est pas chiffré par mot de passe : son serveur garderait la clé de la copie. Exportez le tableau en .excalidraw, puis importez-le là-bas.';
const KEPT = 'Le tableau est arrivé, mais il n’a pas pu être supprimé d’ici : supprimez-le depuis la liste.';

/** La part de la barre que tiennent les images ; le reste va à la lecture. */
const READ_SHARE = 0.1;

/**
 * Un tableau scellé porté vers un autre espace : le serveur ne peut pas le
 * relire, ce navigateur l'ouvre ici et le réécrit là-bas, scellé sous une clé
 * neuve quand l'arrivée a des clés de navigateur, ordinaire sinon.
 */
export async function carryBoard(ctx: ItemCarryContext): Promise<string> {
    const boardId = Number(ctx.itemId);
    const there = portOf(ctx.to, ctx.unlockedThere);
    const tier = ctx.there;
    if (tier !== null) {
        if (!(await there.list()).sealable) throw new TransferRefused(FORBIDDEN_THERE);
        if (tier.protection === 'escrowed' && ctx.here.protection !== 'escrowed')
            throw new TransferRefused(ESCROWED_THERE);
    }
    const source = await openSealedBoard(here, boardId, codecUnder(ctx.here));
    let copy: BoardSummary;
    try {
        ctx.report(READ_SHARE);
        copy = await writeBoard(there, source.draft, tier === null ? null : () => newBoardSeal(tier), {
            signal: ctx.signal,
            report: (value) => ctx.report(READ_SHARE + (1 - READ_SHARE) * value)
        });
    } finally {
        await source.leave();
    }
    if (ctx.leave) {
        await here
            .unlocked(() => here.remove({ boardId }))
            .catch(() => {
                throw new TransferRefused(KEPT);
            });
    }
    ctx.report(1);
    return String(copy.id);
}

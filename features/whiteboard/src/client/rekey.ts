import type { ClientCipher } from '@deveye/types/sdk/client';
import { openItemKey, randomUuid, withClientKey, withSecrecy } from 'deveye-sdk-client';

import { BOARD_KEY_CELL, isStaleBoardKey } from '../contracts/domain';
import { rekeyBoard, type RekeyOutcome } from '../contracts/rekey';
import { sealedBoardCodec, type SealedBoardCodec } from '../contracts/sealedBoard';
import { TransferRefused } from '../contracts/transfer';
import { manifest } from '../manifest';
import { api } from './api';
import { aliasId, newBoardSeal } from './sealed';

/** Tire une clé neuve au tableau depuis ce siège de sa séance, sous les clés `tier` de l'onglet. */
export function renewFromSeat(boardId: number, clientId: string, tier: ClientCipher): Promise<RekeyOutcome> {
    const seat = { boardId, clientId };
    return rekeyBoard(
        {
            begin: () => api.send('whiteboard.rekeyBegin', seat, { timeoutMs: 60_000 }),
            files: (fileIds) => api.send('whiteboard.files', { boardId, fileIds }, { timeoutMs: 60_000 }),
            file: (image) => api.send('whiteboard.rekeyFile', { ...seat, ...image }, { timeoutMs: 120_000 }),
            commit: (input) => api.send('whiteboard.rekey', { ...seat, ...input }, { timeoutMs: 60_000 })
        },
        async (cell) => sealedBoardCodec(await openItemKey(tier, BOARD_KEY_CELL, cell), aliasId),
        () => newBoardSeal(tier)
    );
}

/** La même chose depuis un siège pris pour l'occasion : pour ce qui s'écrit hors de l'éditeur. */
export async function renewBoardKey(boardId: number, tier: ClientCipher): Promise<RekeyOutcome> {
    const seat = { boardId, clientId: randomUuid() };
    await withSecrecy(() => api.send('whiteboard.join', seat, { timeoutMs: 30_000 }));
    try {
        return await renewFromSeat(boardId, seat.clientId, tier);
    } finally {
        api.send('whiteboard.leave', seat).catch(() => undefined);
    }
}

/**
 * Renomme un tableau scellé hors de son éditeur. Quand le serveur répond que
 * sa clé est à renouveler, elle l'est d'ici, et le titre part sous la neuve.
 */
export async function renameSealed(
    boardId: number,
    title: string,
    codec: SealedBoardCodec,
    kid: number
): Promise<void> {
    const send = async (under: SealedBoardCodec, rank: number): Promise<unknown> => {
        const sealedTitle = await under.sealTitle(title);
        return withSecrecy(() => api.send('whiteboard.rename', { boardId, title: '', sealedTitle, kid: rank }));
    };
    try {
        await send(codec, kid);
    } catch (e) {
        if (!isStaleBoardKey(e)) throw e;
        const outcome = await withClientKey(manifest, (tier) => renewBoardKey(boardId, tier));
        if (outcome.state !== 'done') {
            throw new TransferRefused(
                outcome.state === 'busy'
                    ? 'Un autre navigateur renouvelle la clé de ce tableau : réessayez dans un instant.'
                    : 'La clé de ce tableau vient d’être renouvelée : réessayez.'
            );
        }
        await send(outcome.codec, outcome.kid);
    }
}

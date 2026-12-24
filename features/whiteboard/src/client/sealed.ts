import type { ClientCipher, ClientKeyProtection, ClientKeyStatus } from '@deveye/types/sdk/client';
import { newItemKey, openItemKey, randomUuid, useClientKey } from 'deveye-sdk-client';
import { useEffect, useState } from 'react';

import { BOARD_KEY_CELL, type BoardSummary } from '../contracts/domain';
import { sealedBoardCodec, type SealedBoardCodec } from '../contracts/sealedBoard';
import { manifest } from '../manifest';

/** Le pseudonyme d'une image : rien qui dise son contenu, dans l'alphabet des identifiants d'image. */
export const aliasId = (): string => randomUuid().replaceAll('-', '');

/** Ce que l'écran écrit d'un tableau scellé dont il ne peut pas lire le titre. */
export const SEALED_TITLE = 'Tableau chiffré';

/**
 * Ce que cet onglet sait d'un tableau scellé de la liste. `locked` : la
 * session est verrouillée, le mot de passe l'ouvrira. `unreadable` : les clés
 * de ce navigateur n'ouvrent pas celle du tableau.
 */
export type BoardSeal =
    { state: 'open'; title: string; codec: SealedBoardCodec } | { state: 'locked' } | { state: 'unreadable' };

/** `null` pour un tableau ordinaire. Ne demande jamais rien : `tier` est ce que l'onglet tient déjà. */
export async function openBoardSeal(
    tier: ClientCipher | null,
    board: Pick<BoardSummary, 'sealed'>
): Promise<BoardSeal | null> {
    const seal = board.sealed;
    if (seal === null) return null;
    if (tier === null || 'locked' in seal) return { state: 'locked' };
    try {
        const codec = sealedBoardCodec(await openItemKey(tier, BOARD_KEY_CELL, seal.key), aliasId);
        return { state: 'open', title: (await codec.openTitle(seal.title)) ?? '', codec };
    } catch {
        return { state: 'unreadable' };
    }
}

/** La clé d'un tableau neuf, tirée ici : sa cellule pour le serveur, son codec pour ce qui part avec. */
export async function newBoardSeal(tier: ClientCipher): Promise<{ key: string; codec: SealedBoardCodec }> {
    const { cell, cipher } = await newItemKey(tier, BOARD_KEY_CELL);
    return { key: cell, codec: sealedBoardCodec(cipher, aliasId) };
}

export function boardTitle(board: Pick<BoardSummary, 'title' | 'sealed'>, seal: BoardSeal | undefined): string {
    if (board.sealed === null) return board.title.trim() || 'Sans titre';
    return seal?.state === 'open' ? seal.title.trim() || 'Sans titre' : SEALED_TITLE;
}

/** Qui peut lire un tableau scellé, en quelques mots : jamais plus que ce que la clé tient. */
export function sealLabel(protection: ClientKeyProtection | null): string {
    if (protection === null) return 'Chiffré';
    return protection === 'escrowed' ? 'Chiffré, clé gardée par le serveur' : 'Chiffré de bout en bout';
}

/** La clé de l'espace n'est pas à ce compte : un membre doit la lui confier, ou il ne peut pas la recevoir. */
export const keyOutOfReach = (key: ClientKeyStatus | null): boolean =>
    key?.state === 'waiting' || key?.state === 'blocked';

/** Ce que la carte d'un tableau scellé dit de lui dans la liste. */
export function sealChip(seal: BoardSeal | undefined, key: ClientKeyStatus | null): string {
    if (seal?.state === 'unreadable') return 'Ne s’ouvre pas dans ce navigateur';
    if (seal?.state === 'open') return sealLabel(key?.state === 'ready' ? key.protection : null);
    if (key?.state === 'waiting') return 'Chiffré, en attente de la clé';
    if (key?.state === 'blocked') return 'Chiffré, clé indisponible';
    return 'Chiffré, session verrouillée';
}

const sealKey = (board: BoardSummary): string => {
    const seal = board.sealed;
    if (seal === null) return '';
    return `${board.id}:${'locked' in seal ? '' : `${seal.key}:${seal.title}`}`;
};

/**
 * Les tableaux scellés de la liste, ouverts par les clés que l'onglet tient.
 * Rien n'est demandé au montage : `unlock` est le geste qui demande le mot de
 * passe.
 */
export function useBoardSeals(boards: readonly BoardSummary[]): {
    seals: ReadonlyMap<number, BoardSeal>;
    /** Où en est la clé de l'espace pour ce compte, une fois lue. */
    keyStatus: ClientKeyStatus | null;
    unlock(): Promise<unknown>;
} {
    const { cipher, status, ensure } = useClientKey(manifest);
    const [seals, setSeals] = useState<ReadonlyMap<number, BoardSeal>>(new Map());
    const key = boards.map(sealKey).filter(Boolean).join('|');

    useEffect(() => {
        if (key === '') {
            setSeals((current) => (current.size === 0 ? current : new Map()));
            return;
        }
        let alive = true;
        void Promise.all(boards.map(async (board) => [board.id, await openBoardSeal(cipher, board)] as const)).then(
            (entries) => {
                if (!alive) return;
                setSeals(new Map(entries.filter((entry): entry is [number, BoardSeal] => entry[1] !== null)));
            }
        );
        return () => {
            alive = false;
        };
        // `key` résume ce que `boards` porte de scellé : la liste change d'identité à chaque relecture.
    }, [key, cipher]);

    return { seals, keyStatus: status, unlock: ensure };
}

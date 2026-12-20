import type { CommandInput, CommandOutput, FeatureId, SealedFeature } from '@deveye/types';
import {
    grantPendingKeys,
    newMemberKey,
    openMemberKeys,
    resealStaleCells,
    type AesKey,
    type CellCipher,
    type CryptoProvider
} from '@deveye/types/crypto';

import type { Keyring } from './ring';

type MemberKeyCommand =
    | 'memberKeys.mine'
    | 'memberKeys.enable'
    | 'memberKeys.pending'
    | 'memberKeys.grant'
    | 'memberKeys.stale'
    | 'memberKeys.reseal';

/** Ce qu'il faut d'une socket pour tenir, transmettre et faire servir les clés que les membres d'un espace se passent. */
export interface MemberKeyConnection {
    send<N extends MemberKeyCommand>(
        command: N,
        input: CommandInput<N>,
        opts?: { workspaceId?: number }
    ): Promise<CommandOutput<N>>;
}

/** Les fonctionnalités d'un espace scellées de bout en bout, vues par ce compte, avec ses exemplaires de leurs clés. */
export type MemberKeyView = CommandOutput<'memberKeys.mine'>;

const refusedAs = (e: unknown, ...codes: string[]): boolean =>
    codes.includes(String((e as { code?: unknown } | null)?.code));

/**
 * Les clés d'une fonctionnalité que ce compte sait ouvrir, par leur rang. Un
 * exemplaire scellé pour une autre paire de clés que la sienne n'y est pas.
 */
export async function openFeatureKeys(
    provider: CryptoProvider,
    ring: Keyring,
    userId: number,
    workspaceId: number,
    entry: SealedFeature
): Promise<ReadonlyMap<number, AesKey>> {
    if (!ring.identity || entry.copies.length === 0) return new Map();
    const pair = await ring.identity.open();
    try {
        return await openMemberKeys(
            provider,
            { workspaceId, feature: entry.feature },
            { userId, ...pair },
            entry.copies
        );
    } finally {
        pair.privateKey.fill(0);
    }
}

/**
 * Passe une fonctionnalité de bout en bout dans un espace partagé : tire sa
 * clé et la pose, scellée pour ce compte seul. Les autres membres la
 * reçoivent ensuite d'un détenteur ({@link distributeMemberKeys}). `kid` est
 * le rang que le serveur annonce libre.
 */
export async function enableMemberKeys(
    provider: CryptoProvider,
    conn: MemberKeyConnection,
    ring: Keyring,
    slot: { workspaceId: number; feature: string; kid: number }
): Promise<void> {
    if (!ring.identity) throw new Error('Activez d’abord le chiffrement par mot de passe de votre compte.');
    const pair = await ring.identity.open();
    try {
        const { sealed } = await newMemberKey(provider, slot, { userId: ring.userId, ...pair });
        await conn.send(
            'memberKeys.enable',
            { feature: slot.feature as FeatureId, kid: slot.kid, sealed },
            { workspaceId: slot.workspaceId }
        );
    } finally {
        pair.privateKey.fill(0);
    }
}

/**
 * Transmet les clés que ce compte détient aux membres qui les attendent, dans
 * tous ses espaces : ce qu'un onglet fait dès qu'il a ouvert sa paire de clés.
 * Rend le nombre d'exemplaires rangés.
 *
 * Un refus du serveur n'arrête rien : la session s'est reverrouillée, la clé
 * a été renouvelée ou le droit s'est perdu entre-temps, et un autre détenteur,
 * ou le prochain déverrouillage, le fera.
 */
export async function distributeMemberKeys(
    provider: CryptoProvider,
    conn: MemberKeyConnection,
    ring: Keyring
): Promise<number> {
    if (!ring.identity) return 0;
    const { userId, pending } = await conn.send('memberKeys.pending', {});
    if (pending.length === 0) return 0;
    let granted = 0;
    const pair = await ring.identity.open();
    try {
        await grantPendingKeys(provider, { userId, ...pair }, pending, async (slot, copies) => {
            try {
                const done = await conn.send(
                    'memberKeys.grant',
                    { feature: slot.feature as FeatureId, kid: slot.kid, copies },
                    { workspaceId: slot.workspaceId }
                );
                granted += done.granted;
            } catch (e) {
                if (!refusedAs(e, 'locked', 'conflict', 'forbidden')) throw e;
            }
        });
    } finally {
        pair.privateKey.fill(0);
    }
    return granted;
}

/**
 * Amène sous la clé des membres ce qui, dans la fonctionnalité, est encore
 * sous une clé que le serveur garde. Faux quand la passe s'est arrêtée en
 * chemin : un lecteur ne rescelle pas, une session reverrouillée non plus.
 */
export async function convertSealedFeature(
    conn: MemberKeyConnection,
    workspaceId: number,
    feature: string,
    cipher: CellCipher
): Promise<boolean> {
    const id = feature as FeatureId;
    try {
        await resealStaleCells(
            () => cipher,
            (after) =>
                conn.send('memberKeys.stale', after === undefined ? { feature: id } : { feature: id, after }, {
                    workspaceId
                }),
            (ticket, cells) => conn.send('memberKeys.reseal', { feature: id, ticket, cells }, { workspaceId })
        );
        return true;
    } catch (e) {
        if (!refusedAs(e, 'locked', 'conflict', 'forbidden')) throw e;
        return false;
    }
}

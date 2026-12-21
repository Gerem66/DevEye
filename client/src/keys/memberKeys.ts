import type { CommandInput, CommandOutput, FeatureId, SealedFeature } from '@deveye/types';
import {
    grantPendingKeys,
    newMemberKey,
    openMemberKeys,
    renewMemberKey,
    resealStaleCells,
    type AesKey,
    type CellCipher,
    type CryptoProvider
} from '@deveye/types/crypto';

import type { Keyring } from './ring';

type MemberKeyCommand =
    | 'memberKeys.mine'
    | 'memberKeys.enable'
    | 'memberKeys.disable'
    | 'memberKeys.forget'
    | 'memberKeys.pending'
    | 'memberKeys.grant'
    | 'memberKeys.rotateBegin'
    | 'memberKeys.rotatePut'
    | 'memberKeys.rotateFinish'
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

/**
 * Trie ceux pour qui l'onglet s'apprête à sceller, et rend ceux qu'il sert :
 * un membre dont la clé de compte n'est plus celle que ce compte retenait
 * n'en est pas (`pins.ts`).
 */
export type AdmitKeys = <T extends { userId: number; publicKey: string }>(members: readonly T[]) => Promise<T[]>;

const refusedAs = (e: unknown, ...codes: string[]): boolean =>
    codes.includes(String((e as { code?: unknown } | null)?.code));

/**
 * Les clés d'une fonctionnalité que ce compte sait ouvrir, par leur rang. Un
 * exemplaire scellé pour une autre paire de clés que la sienne n'y est pas.
 */
export async function openFeatureKeys(
    provider: CryptoProvider,
    ring: Pick<Keyring, 'identity'>,
    userId: number,
    workspaceId: number,
    entry: Pick<SealedFeature, 'feature' | 'copies'>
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

/** Une clé à renouveler, ou des cellules à passer sous la clé courante, dans un des espaces de ce compte. */
export type DueRenewal = CommandOutput<'memberKeys.pending'>['renewals'][number];

/**
 * Transmet les clés que ce compte détient aux membres qui les attendent, dans
 * tous ses espaces : ce qu'un onglet fait dès qu'il a ouvert sa paire de clés.
 * Rend le nombre d'exemplaires rangés, et ce qu'il reste à cet appareil à
 * renouveler ou à resceller ({@link renewSealedFeature}). `admit` voit passer
 * tous ceux qui ouvrent ce que le compte détient, servis ou non, et retient
 * leur clé.
 *
 * Un refus du serveur n'arrête rien : la session s'est reverrouillée, la clé
 * a été renouvelée ou le droit s'est perdu entre-temps, et un autre détenteur,
 * ou le prochain déverrouillage, le fera.
 */
export async function distributeMemberKeys(
    provider: CryptoProvider,
    conn: MemberKeyConnection,
    ring: Keyring,
    admit: AdmitKeys
): Promise<{ granted: number; renewals: DueRenewal[] }> {
    if (!ring.identity) return { granted: 0, renewals: [] };
    const { userId, pending, renewals, members } = await conn.send('memberKeys.pending', {});
    const admitted = new Map((await admit(members)).map((member) => [member.userId, member.publicKey]));
    // Servi sous la clé que le compte a admise, pas sous une autre annoncée entre les deux lectures.
    const served = pending
        .map((slot) => ({
            ...slot,
            waiting: slot.waiting.filter((member) => admitted.get(member.userId) === member.publicKey)
        }))
        .filter((slot) => slot.waiting.length > 0);
    if (served.length === 0) return { granted: 0, renewals };
    let granted = 0;
    const pair = await ring.identity.open();
    try {
        await grantPendingKeys(provider, { userId, ...pair }, served, async (slot, copies) => {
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
    return { granted, renewals };
}

/** Ce qu'une passe a fait de la clé d'une fonctionnalité. */
export interface RenewalOutcome {
    /** Une clé neuve a été posée. */
    renewed: boolean;
    /** Le serveur ne tient plus la même chose : une clé posée ou retirée, des cellules rescellées. */
    changed: boolean;
    /** Tout est sous la clé courante, et les clés d'avant sont retirées. */
    done: boolean;
    /** Ce qui reste hors de la clé courante quand la passe s'arrête là ; `null` si elle n'a pas pu le lire. */
    stale: number | null;
    /** Un autre appareil y travaille : rien à faire avant cette date, en secondes. */
    busyUntil: number | null;
}

/**
 * Le travail d'un détenteur qui peut écrire sur la clé d'une fonctionnalité,
 * sous le bail que le serveur lui donne : tirer la clé suivante quand un
 * membre qui la détenait a perdu son droit, la sceller pour ceux qui l'ont
 * encore, passer dessous ce qui est scellé sous une autre, puis faire retirer
 * les clés d'avant. `cipherOf` rend le chiffre du coffre tel que le compte le
 * tient, relu après la pose d'une clé ; `null` quand il ne l'ouvre pas. Un
 * membre que `admit` écarte ne reçoit pas la clé neuve : il l'attend, comme
 * avant d'avoir reçu la première.
 *
 * La même passe ramène sous la clé de l'espace une fonctionnalité dont les
 * membres retirent ce chiffrement ({@link disableMemberKeys}) : le serveur
 * n'y demande plus de clé, et retire celles des membres une fois vidées.
 *
 * Un refus du serveur arrête la passe sans rien casser : un autre appareil a
 * repris le bail, la session s'est reverrouillée, le droit s'est perdu. Ce
 * qui reste se reprend de là, par cet appareil ou un autre.
 */
export async function renewSealedFeature(
    provider: CryptoProvider,
    conn: MemberKeyConnection,
    ring: Keyring,
    slot: { workspaceId: number; feature: string },
    cipherOf: () => Promise<CellCipher | null>,
    admit: AdmitKeys
): Promise<RenewalOutcome> {
    const feature = slot.feature as FeatureId;
    const at = { workspaceId: slot.workspaceId };
    const outcome: RenewalOutcome = { renewed: false, changed: false, done: false, stale: null, busyUntil: null };
    try {
        // Un second tour : un départ survenu pendant le premier demande une clé de plus.
        for (let turn = 0; turn < 2; turn += 1) {
            const begun = await conn.send('memberKeys.rotateBegin', { feature }, at);
            if (begun.step === 'idle') return { ...outcome, done: true, stale: 0 };
            if (begun.step === 'busy') return { ...outcome, busyUntil: begun.lease.until };
            if (begun.step === 'key') {
                if (!ring.identity) return outcome;
                const pair = await ring.identity.open();
                try {
                    const copies = await renewMemberKey(
                        provider,
                        { ...slot, kid: begun.kid },
                        { userId: ring.userId, ...pair },
                        await admit(begun.recipients)
                    );
                    await conn.send('memberKeys.rotatePut', { feature, kid: begun.kid, copies }, at);
                    outcome.renewed = true;
                    outcome.changed = true;
                } finally {
                    pair.privateKey.fill(0);
                }
            }
            const cipher = await cipherOf();
            if (cipher) {
                const sent = await resealStaleCells(
                    () => cipher,
                    (after) =>
                        conn.send('memberKeys.stale', after === undefined ? { feature } : { feature, after }, at),
                    (ticket, cells) => conn.send('memberKeys.reseal', { feature, ticket, cells }, at)
                );
                if (sent > 0) outcome.changed = true;
            }
            const finished = await conn.send('memberKeys.rotateFinish', { feature }, at);
            if (finished.done) outcome.changed = true;
            outcome.done = finished.done;
            outcome.stale = finished.stale;
            if (!finished.done) return outcome;
        }
        return outcome;
    } catch (e) {
        if (!refusedAs(e, 'locked', 'conflict', 'forbidden')) throw e;
        // Le bail ne sert plus à cet appareil : rendu, un autre détenteur reprend sans l'attendre.
        await conn.send('memberKeys.rotateFinish', { feature }, at).catch(() => {});
        return { ...outcome, done: false };
    }
}

/**
 * Demande le retour d'une fonctionnalité sous la clé de l'espace, que le
 * serveur garde. Rien n'est encore déplacé : la passe de
 * {@link renewSealedFeature} s'en charge, dans le navigateur d'un détenteur.
 */
export async function disableMemberKeys(
    conn: MemberKeyConnection,
    slot: { workspaceId: number; feature: string }
): Promise<void> {
    await conn.send('memberKeys.disable', { feature: slot.feature as FeatureId }, { workspaceId: slot.workspaceId });
}

/**
 * Abandonne la clé d'une fonctionnalité que plus aucun membre ne détient : ce
 * qu'elle scellait ne s'ouvrira plus, et la fonctionnalité revient sous la clé
 * de l'espace. Rend le nombre d'éléments perdus.
 */
export async function forgetMemberKeys(
    conn: MemberKeyConnection,
    slot: { workspaceId: number; feature: string }
): Promise<number> {
    const { lost } = await conn.send(
        'memberKeys.forget',
        { feature: slot.feature as FeatureId },
        { workspaceId: slot.workspaceId }
    );
    return lost;
}

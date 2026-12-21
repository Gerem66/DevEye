import type { AccountIdentity, AccountKeyPins } from '@deveye/types';

import type { Database } from '@/db';
import type { LiveTransport } from '@/live/hub';
import { staleKeys } from './clientKeys';

/**
 * La paire de clés d'un compte, vue du serveur : il donne la moitié publique,
 * range la moitié privée emballée, et veille comme pour les clés du navigateur
 * (`clientKeys.ts`) à ce qu'aucun geste sur le mot de passe ne la laisse sous
 * une clé qui n'existe plus. Seul un compte chiffré par mot de passe en a une.
 */

type Db = Pick<Database, 'userIdentityKeys'>;

export async function accountIdentity(db: Db, userId: number): Promise<AccountIdentity | null> {
    const row = await db.userIdentityKeys.get(userId);
    return row && { publicKey: row.public_key, wrapped: row.wrapped, recoveryCopy: row.recovery_wrapped !== null };
}

/** La paire que l'appareil vient de tirer. Un compte n'en a qu'une : un autre onglet a pu le devancer. */
export async function addIdentity(
    db: Db,
    userId: number,
    identity: { publicKey: string; wrapped: string; recoveryWrapped?: string }
): Promise<void> {
    const added = await db.userIdentityKeys.insert(
        userId,
        identity.publicKey,
        identity.wrapped,
        identity.recoveryWrapped ?? null
    );
    if (!added) throw staleKeys();
}

/**
 * La paire stockée ne s'ouvre plus sur l'appareil du compte : celle qu'il vient
 * de tirer la remplace. Ce que le compte retenait des clés des autres part avec
 * l'ancienne, sous laquelle c'était scellé.
 */
export async function replaceIdentity(
    db: Db,
    userId: number,
    identity: { publicKey: string; wrapped: string; recoveryWrapped?: string }
): Promise<void> {
    if ((await db.userIdentityKeys.get(userId)) === null) throw staleKeys();
    await db.userIdentityKeys.remove(userId);
    await addIdentity(db, userId, identity);
}

/** Ce que le compte retient des clés des autres, tel que son appareil l'a scellé. */
export async function keyPins(db: Db, userId: number): Promise<AccountKeyPins> {
    return (await db.userIdentityKeys.pins(userId)) ?? { sealed: null, revision: 0 };
}

/** La liste qu'un appareil vient de sceller. Un autre a pu écrire depuis sa lecture : il relit, fusionne et refait. */
export async function setKeyPins(db: Db, userId: number, sealed: string, revision: number): Promise<number> {
    if ((await db.userIdentityKeys.get(userId)) === null) throw staleKeys();
    const next = await db.userIdentityKeys.setPins(userId, sealed, revision);
    if (next === null) throw staleKeys();
    return next;
}

/** Le mot de passe change : la paire, si le compte en a une, arrive sous la clé du nouveau. */
export async function rewrapIdentity(db: Db, userId: number, sent: { wrapped: string } | undefined): Promise<void> {
    if (((await db.userIdentityKeys.get(userId)) !== null) !== (sent !== undefined)) throw staleKeys();
    if (sent) await db.userIdentityKeys.setWrapped(userId, sent.wrapped);
}

/** Un code de récupération neuf : la paire, si le compte en a une, en reçoit la copie. */
export async function setIdentityRecoveryCopy(
    db: Db,
    userId: number,
    sent: { recoveryWrapped: string } | undefined
): Promise<void> {
    if (((await db.userIdentityKeys.get(userId)) !== null) !== (sent !== undefined)) throw staleKeys();
    if (sent) await db.userIdentityKeys.setRecoveryCopy(userId, sent.recoveryWrapped);
}

/** Le chiffrement par mot de passe s'arrête : la moitié privée n'est pas au serveur de la garder, la paire disparaît. */
export const dropIdentity = (db: Db, userId: number): Promise<void> => db.userIdentityKeys.remove(userId);

/**
 * Le mot de passe est perdu, le code de récupération a servi. Une paire qui
 * avait sa copie sous ce code revient sous le nouveau mot de passe et le
 * nouveau code. Sans copie, plus rien ne l'ouvre : elle est retirée, et
 * l'appareil en tirera une autre au prochain déverrouillage.
 */
export async function restoreIdentity(
    db: Db,
    userId: number,
    sent: { wrapped: string; recoveryWrapped: string } | undefined
): Promise<{ lost: boolean }> {
    const row = await db.userIdentityKeys.get(userId);
    if ((row !== null && row.recovery_wrapped !== null) !== (sent !== undefined)) throw staleKeys();
    if (sent) {
        await db.userIdentityKeys.setWrapped(userId, sent.wrapped);
        await db.userIdentityKeys.setRecoveryCopy(userId, sent.recoveryWrapped);
        return { lost: false };
    }
    if (!row) return { lost: false };
    await db.userIdentityKeys.remove(userId);
    return { lost: true };
}

/** La copie de la paire sous le code de récupération : ce qu'un mot de passe oublié peut encore sauver. */
export async function identityRecoveryCopy(db: Db, userId: number): Promise<{ recoveryWrapped: string } | null> {
    const row = await db.userIdentityKeys.get(userId);
    return row?.recovery_wrapped ? { recoveryWrapped: row.recovery_wrapped } : null;
}

/**
 * La paire d'un compte vient de naître ou de partir : chaque membre de ses
 * espaces partagés relit les clés publiques qu'il y voit. Par compte et non
 * par salle, un membre assis ailleurs ne recevant pas la diffusion de celui-ci.
 */
export async function announceIdentity(
    db: Pick<Database, 'workspaces' | 'workspaceMembers'>,
    live: Pick<LiveTransport, 'userChanged'> | undefined,
    userId: number
): Promise<void> {
    if (!live) return;
    const shared = (await db.workspaces.findAccessibleByUser(userId))
        .filter((w) => w.kind === 'shared')
        .map((w) => w.id);
    for (const member of await db.workspaceMembers.listByWorkspaceIds(shared)) {
        live.userChanged(member.user_id, member.workspace_id, ['workspace'], null);
    }
}

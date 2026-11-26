import type { SecrecyStatus } from '@deveye/types';

import { authKeyOfPassword, hashAuthKey } from '@/auth/authKey';
import type { Database } from '@/db';
import { deleteUserEverywhere } from '@/features/_users';
import type { LiveHub } from '@/live/hub';
import { openAccount } from '@/Services/accounts';
import type { TestClient } from './client';
import { deviceAuthKey, deviceKeys } from './device';
import type { TestIdentity } from './identity';

export interface TestSession extends TestIdentity {
    userId: number;
    workspaceId: number;
    client: TestClient;
}

/** Qui supprime : l'administrateur qui a lancé l'essai, ou personne (0) pour le ménage du démarrage. */
export interface Remover {
    userId: number;
    workspaceId: number;
}

/** Qui supprime au nom d'un administrateur : lui, depuis son espace personnel. */
export async function removerOf(db: Database, launcher: { id: number }): Promise<Remover> {
    const row = await db.users.findById(launcher.id);
    return { userId: launcher.id, workspaceId: row?.personal_workspace_id ?? 0 };
}

/**
 * Un compte jetable, créé par le même chemin qu'une inscription. `authKeyHash`
 * : le hachage de la clé de connexion de l'identité, quand plusieurs comptes
 * partagent leur mot de passe (deux Argon2 par compte pèseraient sur la
 * mesure). `moderator` : le compte naît modérateur de l'instance.
 */
export async function openTestAccount(
    db: Database,
    identity: TestIdentity,
    { authKeyHash, moderator = false }: { authKeyHash?: string; moderator?: boolean } = {}
): Promise<{ userId: number; workspaceId: number }> {
    const hash = authKeyHash ?? (await hashAuthKey(await authKeyOfPassword(identity.password)));
    const { user, personalWorkspaceId } = await db.transaction((tx) =>
        openAccount(tx, {
            email: identity.email,
            username: identity.username,
            authKeyHash: hash,
            role: moderator ? 'moderator' : 'user',
            termsAcceptedAt: null
        })
    );
    return { userId: user.id, workspaceId: personalWorkspaceId };
}

/** Se connecter comme une page : la route de connexion, puis la socket. */
export async function signIn(client: TestClient, identity: TestIdentity): Promise<void> {
    await client.api('/api/auth/login', {
        username: identity.username,
        authKey: await deviceAuthKey(client, identity.password)
    });
    await client.connect();
}

/**
 * Supprime un compte jetable par le vrai chemin (modules prévenus, cascade,
 * sessions fermées), puis ce qu'il laisse hors de la cascade : ses lignes de
 * journal et une inscription en attente à son adresse.
 */
export async function removeTestAccount(
    { db, live }: { db: Database; live: LiveHub },
    account: { userId: number; email: string },
    by: Remover
): Promise<void> {
    await deleteUserEverywhere({ db, live }, account.userId, by);
    await db.debug.purgeLogsOf([account.userId]);
    await db.debug.purgeSignupsLike(account.email);
}

/**
 * La clé de session qu'un appareil tire d'un mot de passe, d'après ce que le
 * statut du compte dit de sa dérivation : ce que `secrecy.unlock` reçoit.
 */
export async function sessionKeyOf(client: TestClient, password: string): Promise<string> {
    const { status } = await client.send<{ status: SecrecyStatus }>('secrecy.status', {});
    if (status.kdf?.scheme !== 'session') throw new Error('Ce compte ne se déverrouille pas par une clé de session');
    return (await deviceKeys(password, status.kdf)).sessionKey;
}

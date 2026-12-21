import crypto from 'crypto';

import type { ClientKey, WorkspaceClientKey } from '@deveye/types';

import type { Database } from '@/db';
import type { ClientKeyState, UserClientKeyRow } from '@/db/repos/clientKeys';
import { FeatureError } from '@/features/_define';
import type Encryption from './Encryption';
import { userClientKeyContext, workspaceClientKeyContext } from './sealContexts';

/**
 * Les clés du navigateur, vues du serveur : il les range, et veille à ce
 * qu'aucun geste sur le compte n'en laisse une derrière lui.
 *
 * Une clé emballée par l'appareil dépend de la clé qu'il tire du mot de passe.
 * Tout ce qui change cette clé (changement de mot de passe, oubli, abandon du
 * chiffrement par mot de passe) doit donc arriver avec chaque clé ré-emballée,
 * dans la même transaction : {@link covers} refuse le geste sinon, plutôt que
 * de laisser une clé que plus rien n'ouvre.
 */

const KEY_BYTES = 32;

/** Ce que l'appareil envoie ne couvre plus les clés du compte : il relit et refait. */
export const staleKeys = (): FeatureError =>
    new FeatureError('conflict', 'Les clés de chiffrement de ce compte ont changé : réessayez');

const wrappedOf = (rows: readonly UserClientKeyRow[]): UserClientKeyRow[] => rows.filter((r) => r.wrapped !== null);

/** Ce que l'appareil envoie couvre-t-il exactement ces clés, une fois chacune ? */
function covers(expected: readonly UserClientKeyRow[], sent: readonly { kid: number }[]): void {
    const kids = new Set(sent.map((k) => k.kid));
    if (kids.size !== sent.length || kids.size !== expected.length || !expected.every((r) => kids.has(r.kid))) {
        throw staleKeys();
    }
}

const nextKid = (rows: readonly { kid: number }[]): number => rows.reduce((max, r) => Math.max(max, r.kid), 0) + 1;

/** Les clés qui servent encore : une clé perdue ne se remet à personne. */
const usable = (rows: readonly UserClientKeyRow[]): (UserClientKeyRow & { state: ClientKeyState })[] =>
    rows.filter((r): r is UserClientKeyRow & { state: ClientKeyState } => r.state !== 'lost');

function toClientKey(crypt: Encryption, row: UserClientKeyRow & { state: ClientKeyState }): ClientKey {
    let held: string | null = null;
    if (row.escrow !== null) {
        const key = crypt.openFor('client-key', row.escrow, userClientKeyContext(row.id));
        if (!key) throw new Error(`Client key ${row.id} failed to decrypt (server key changed?)`);
        held = key.toString('base64url');
        key.fill(0);
    }
    return {
        kid: row.kid,
        state: row.state,
        wrapped: row.wrapped,
        held,
        recoveryCopy: row.recovery_wrapped !== null
    };
}

/**
 * Les clés du compte, telles que son appareil les reçoit. Un compte sans
 * chiffrement par mot de passe y gagne sa première clé : le serveur la tire et
 * la garde, puisqu'il lirait de toute façon.
 */
export async function listClientKeys(
    db: Database,
    crypt: Encryption,
    userId: number,
    passwordWrapped: boolean
): Promise<ClientKey[]> {
    let rows = await db.userClientKeys.list(userId);
    if (!passwordWrapped && !rows.some((r) => r.state === 'current')) {
        const kid = nextKid(rows);
        const raw = crypto.randomBytes(KEY_BYTES);
        // Deux onglets qui s'ouvrent ensemble : un seul gagne ce `kid`, l'autre relit.
        await db.userClientKeys.insertHeld(userId, kid, (rowId) =>
            crypt.sealFor('client-key', raw, userClientKeyContext(rowId))
        );
        raw.fill(0);
        rows = await db.userClientKeys.list(userId);
    }
    return usable(rows).map((row) => toClientKey(crypt, row));
}

/** Une clé neuve que l'appareil vient de tirer : elle devient la courante, les autres passent en retrait. */
export async function addWrappedClientKey(
    db: Database,
    userId: number,
    key: { kid: number; wrapped: string; recoveryWrapped?: string }
): Promise<void> {
    const rows = await db.userClientKeys.list(userId);
    if (key.kid !== nextKid(rows)) throw staleKeys();
    if (!(await db.userClientKeys.insertWrapped(userId, key.kid, key.wrapped, key.recoveryWrapped ?? null))) {
        throw staleKeys();
    }
    await db.userClientKeys.retireOthers(userId, key.kid);
}

/** Le mot de passe change : chaque clé emballée arrive sous la clé du nouveau. */
export async function rewrapClientKeys(
    db: Database,
    userId: number,
    sent: readonly { kid: number; wrapped: string }[]
): Promise<void> {
    covers(wrappedOf(await db.userClientKeys.list(userId)), sent);
    for (const key of sent) await db.userClientKeys.setWrapped(userId, key.kid, key.wrapped);
}

/** Un code de récupération neuf : chaque clé emballée en reçoit la copie. */
export async function setRecoveryCopies(
    db: Database,
    userId: number,
    sent: readonly { kid: number; recoveryWrapped: string }[]
): Promise<void> {
    covers(wrappedOf(await db.userClientKeys.list(userId)), sent);
    for (const key of sent) await db.userClientKeys.setRecoveryCopy(userId, key.kid, key.recoveryWrapped);
}

/** Le chiffrement par mot de passe s'arrête : l'appareil remet chaque clé, que le serveur garde désormais. */
export async function holdClientKeys(
    db: Database,
    crypt: Encryption,
    userId: number,
    sent: readonly { kid: number; key: string }[]
): Promise<void> {
    const rows = wrappedOf(await db.userClientKeys.list(userId));
    covers(rows, sent);
    for (const row of rows) {
        const raw = Buffer.from(sent.find((k) => k.kid === row.kid)?.key ?? '', 'base64url');
        if (raw.length !== KEY_BYTES) throw new FeatureError('validation', 'Clé de chiffrement mal formée');
        await db.userClientKeys.hold(userId, row.kid, crypt.sealFor('client-key', raw, userClientKeyContext(row.id)));
        raw.fill(0);
    }
}

/**
 * Le mot de passe est perdu, le code de récupération a servi. Une clé qui
 * avait sa copie sous ce code revient sous le nouveau mot de passe et le
 * nouveau code. Une clé sans copie n'a plus rien qui l'ouvre : elle est
 * perdue, avec ce qu'elle scellait, et son rang ne sera pas redonné.
 */
export async function restoreClientKeys(
    db: Database,
    userId: number,
    sent: readonly { kid: number; wrapped: string; recoveryWrapped: string }[]
): Promise<{ lost: number }> {
    const rows = wrappedOf(await db.userClientKeys.list(userId));
    const recoverable = rows.filter((r) => r.recovery_wrapped !== null);
    covers(recoverable, sent);
    for (const key of sent) {
        await db.userClientKeys.setWrapped(userId, key.kid, key.wrapped);
        await db.userClientKeys.setRecoveryCopy(userId, key.kid, key.recoveryWrapped);
    }
    const lost = rows.filter((r) => r.recovery_wrapped === null);
    for (const row of lost) await db.userClientKeys.lose(userId, row.kid);
    return { lost: lost.length };
}

/** Les copies sous le code de récupération des clés du compte : ce qu'un mot de passe oublié peut encore sauver. */
export async function recoveryCopies(
    db: Database,
    userId: number
): Promise<{ kid: number; recoveryWrapped: string }[]> {
    return (await db.userClientKeys.list(userId)).flatMap((r) =>
        r.wrapped !== null && r.recovery_wrapped !== null ? [{ kid: r.kid, recoveryWrapped: r.recovery_wrapped }] : []
    );
}

/**
 * Le rang libre suivant dans un espace partagé. Sa clé et celles de ses
 * fonctionnalités scellées de bout en bout se partagent une seule suite : une
 * cellule ne dit sa clé que par son rang.
 */
export async function nextWorkspaceKid(
    db: Pick<Database, 'workspaceClientKeys' | 'memberKeys'>,
    workspaceId: number
): Promise<number> {
    return nextKid([
        ...(await db.workspaceClientKeys.list(workspaceId)),
        ...(await db.memberKeys.keys(workspaceId)),
        // Une clé retirée ou abandonnée a pu laisser derrière elle des cellules, ou une copie dans un onglet.
        ...(await db.memberKeys.spentKids(workspaceId))
    ]);
}

/** Les rangs des clés du compte perdues avec un mot de passe oublié : ce qu'elles scellaient ne s'ouvrira plus. */
export async function lostClientKids(db: Pick<Database, 'userClientKeys'>, userId: number): Promise<number[]> {
    return (await db.userClientKeys.list(userId)).filter((row) => row.state === 'lost').map((row) => row.kid);
}

/** Les rangs des clés de fonctionnalité que cet espace a abandonnées, plus aucun membre ne les détenant. */
export async function lostWorkspaceKids(db: Pick<Database, 'memberKeys'>, workspaceId: number): Promise<number[]> {
    return (await db.memberKeys.spentKids(workspaceId)).filter((spent) => spent.lost).map((spent) => spent.kid);
}

/** Les clés d'un espace partagé, que le serveur tire et garde pour ses membres. */
export async function listWorkspaceClientKeys(
    db: Database,
    crypt: Encryption,
    workspaceId: number
): Promise<WorkspaceClientKey[]> {
    let rows = await db.workspaceClientKeys.list(workspaceId);
    if (!rows.some((r) => r.state === 'current')) {
        const raw = crypto.randomBytes(KEY_BYTES);
        await db.workspaceClientKeys.insertHeld(workspaceId, await nextWorkspaceKid(db, workspaceId), (rowId) =>
            crypt.sealFor('client-key', raw, workspaceClientKeyContext(rowId))
        );
        raw.fill(0);
        rows = await db.workspaceClientKeys.list(workspaceId);
    }
    return rows.flatMap((row) => {
        if (row.escrow === null) return [];
        const key = crypt.openFor('client-key', row.escrow, workspaceClientKeyContext(row.id));
        if (!key) throw new Error(`Workspace client key ${row.id} failed to decrypt (server key changed?)`);
        const held = key.toString('base64url');
        key.fill(0);
        return [{ kid: row.kid, state: row.state, held }];
    });
}

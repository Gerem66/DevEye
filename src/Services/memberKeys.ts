import type { FeatureId, MemberKeyStanding } from '@deveye/types';

import type { Database } from '@/db';
import type { FeatureKeyRow, MemberKeyRow, SealedFeatureRow } from '@/db/repos/memberKeys';
import type { LiveTransport } from '@/live/hub';
import { grantsFor } from '@/features/_access';
import { moduleClientCells, moduleManifest } from '@/features/_sdk/register';

/**
 * Les clés des fonctionnalités d'un espace partagé passées de bout en bout,
 * vues du serveur : il range l'exemplaire scellé pour chaque membre, sans
 * savoir en ouvrir aucun, et tient le compte de qui a droit à quoi.
 *
 * Il ne renouvelle rien lui-même : quand un membre qui détenait une clé perd
 * le droit d'ouvrir la fonctionnalité, son exemplaire est retiré et la clé est
 * notée « à renouveler », ce qu'un navigateur fera.
 */

type Db = Pick<Database, 'workspaces' | 'workspaceRoles' | 'memberKeys' | 'userIdentityKeys'>;

const nowSeconds = (): number => Math.floor(Date.now() / 1000);

/** Une fonctionnalité dont le module accepte d'être scellée de bout en bout dans un espace partagé. */
export function sealable(feature: string): boolean {
    return (
        moduleManifest(feature)?.clientTier?.memberKeys === true &&
        moduleClientCells().some((cell) => cell.feature === feature)
    );
}

/**
 * Qui a le droit d'ouvrir chacune de ces fonctionnalités dans l'espace : son
 * propriétaire, et les membres dont le rôle l'accorde, en lecture comme en
 * écriture. Une pause de l'offre n'y change rien : elle ferme la porte sans
 * rien retirer de ce que le membre tient.
 */
export async function entitled(
    db: Pick<Database, 'workspaces' | 'workspaceRoles'>,
    workspaceId: number,
    features: readonly string[]
): Promise<Map<string, Set<number>>> {
    const out = new Map(features.map((feature) => [feature, new Set<number>()]));
    const workspace = await db.workspaces.findById(workspaceId);
    if (!workspace || features.length === 0) return out;
    const roles = new Map((await db.workspaceRoles.listByWorkspace(workspaceId)).map((role) => [role.id, role]));
    const members = await db.workspaceRoles.memberRoles(workspaceId);
    // Le propriétaire même si sa ligne de membre manquait : son droit ne vient pas d'elle.
    const seen = new Set<number>();
    for (const member of [{ userId: workspace.owner_user_id, roleId: null }, ...members]) {
        if (seen.has(member.userId)) continue;
        seen.add(member.userId);
        const isOwner = member.userId === workspace.owner_user_id;
        const granted = grantsFor(isOwner, member.roleId === null ? null : (roles.get(member.roleId) ?? null));
        for (const feature of features) {
            if (granted.features.has(feature as FeatureId)) out.get(feature)?.add(member.userId);
        }
    }
    return out;
}

/** Les membres de l'espace pour qui on peut sceller, avec leur clé publique : ceux qui ont une paire de clés. */
export async function eligible(
    db: Pick<Database, 'userIdentityKeys'>,
    workspaceId: number
): Promise<Map<number, string>> {
    return new Map(
        (await db.userIdentityKeys.publicKeysOfMembers(workspaceId)).map((row) => [row.user_id, row.public_key])
    );
}

/** Une fonctionnalité scellée d'un espace, avec ses clés et qui les tient. */
export interface SealedFeatureState {
    row: SealedFeatureRow;
    /** La clé sous laquelle sceller. */
    current: FeatureKeyRow;
    keys: FeatureKeyRow[];
    /** Les exemplaires de ses clés, toutes générations. */
    copies: MemberKeyRow[];
    entitled: ReadonlySet<number>;
}

/** Ceux qui tiennent la clé courante. */
export const holdersOf = (state: SealedFeatureState): number[] =>
    state.copies.filter((copy) => copy.key_id === state.current.id).map((copy) => copy.user_id);

async function load(db: Db, workspaceId: number): Promise<SealedFeatureState[]> {
    const rows = await db.memberKeys.sealedFeatures(workspaceId);
    if (rows.length === 0) return [];
    const keys = await db.memberKeys.keys(workspaceId);
    const copies = await db.memberKeys.copies(workspaceId);
    const rights = await entitled(
        db,
        workspaceId,
        rows.map((row) => row.feature)
    );
    return rows.flatMap((row) => {
        const own = keys.filter((key) => key.feature === row.feature);
        const current = own.find((key) => key.state === 'current');
        if (!current) return [];
        const ids = new Set(own.map((key) => key.id));
        return [
            {
                row,
                current,
                keys: own,
                copies: copies.filter((copy) => ids.has(copy.key_id)),
                entitled: rights.get(row.feature) ?? new Set<number>()
            }
        ];
    });
}

/**
 * L'état des fonctionnalités scellées d'un espace, une fois retirés les
 * exemplaires de qui n'a plus le droit de les ouvrir. Une clé qu'un tel membre
 * détenait est notée à renouveler : il l'a eue en main. À appeler partout où
 * un droit se perd ; les lectures le rappellent en filet.
 */
export async function reconcile(
    db: Db,
    workspaceId: number,
    now: number = nowSeconds()
): Promise<SealedFeatureState[]> {
    const states = await load(db, workspaceId);
    for (const state of states) {
        const gone = [...new Set(state.copies.filter((c) => !state.entitled.has(c.user_id)).map((c) => c.user_id))];
        if (gone.length === 0) continue;
        await db.memberKeys.removeCopies(
            workspaceId,
            state.keys.map((key) => key.id),
            gone
        );
        await db.memberKeys.markRenewalDue(workspaceId, state.row.feature, now);
        state.copies = state.copies.filter((copy) => !gone.includes(copy.user_id));
        if (state.row.renewal_due === null) state.row = { ...state.row, renewal_due: now };
    }
    return states;
}

/**
 * Les droits de l'espace viennent de changer. Qui n'ouvre plus une
 * fonctionnalité scellée perd ses exemplaires, et les détenteurs d'une clé
 * qu'un membre attend désormais l'apprennent : par compte et non par salle,
 * pour qu'un détenteur assis dans un autre espace la transmette aussi.
 */
export async function rightsChanged(
    db: Db,
    live: Pick<LiveTransport, 'userChanged'> | undefined,
    workspaceId: number
): Promise<void> {
    const states = await reconcile(db, workspaceId);
    if (!live || states.length === 0) return;
    const identities = await eligible(db, workspaceId);
    const holders = new Set(
        states.flatMap((state) => (waitingFor(state, identities).length > 0 ? holdersOf(state) : []))
    );
    for (const userId of holders) live.userChanged(userId, workspaceId, ['workspace'], null);
}

/**
 * Un compte va disparaître : chaque clé qu'il détenait est notée à renouveler.
 * Avant la suppression, qui emporte ses exemplaires.
 */
export async function markDeparture(db: Db, userId: number, now: number = nowSeconds()): Promise<void> {
    for (const workspaceId of await db.memberKeys.workspacesHeldBy(userId)) {
        for (const state of await load(db, workspaceId)) {
            if (state.copies.some((copy) => copy.user_id === userId)) {
                await db.memberKeys.markRenewalDue(workspaceId, state.row.feature, now);
            }
        }
    }
}

/**
 * La paire de clés d'un compte n'existe plus (chiffrement par mot de passe
 * arrêté, mot de passe oublié sans copie sous le code) : ses exemplaires ne
 * s'ouvrent plus, ils sont retirés. Rien à renouveler : il n'a rien perdu de
 * ses droits, un détenteur lui transmettra la clé pour sa nouvelle paire.
 */
export const forgetCopiesOf = (db: Pick<Database, 'memberKeys'>, userId: number): Promise<void> =>
    db.memberKeys.removeCopiesOfUser(userId);

/** Les fonctionnalités dont ce compte est le seul à tenir la clé courante : sans lui, plus personne ne les ouvre. */
export async function soleHoldings(db: Db, userId: number): Promise<{ workspaceId: number; feature: string }[]> {
    const out: { workspaceId: number; feature: string }[] = [];
    for (const workspaceId of await db.memberKeys.workspacesHeldBy(userId)) {
        for (const state of await load(db, workspaceId)) {
            const holders = holdersOf(state);
            if (holders.length === 1 && holders[0] === userId) out.push({ workspaceId, feature: state.row.feature });
        }
    }
    return out;
}

/** Où en est chaque membre qui a droit à la fonctionnalité. `state` absent : elle n'est pas scellée, personne ne tient rien. */
export function standings(
    rights: ReadonlySet<number>,
    identities: ReadonlyMap<number, string>,
    state: SealedFeatureState | undefined
): { userId: number; standing: MemberKeyStanding }[] {
    const holders = new Set(state ? holdersOf(state) : []);
    return [...rights]
        .sort((a, b) => a - b)
        .map((userId) => ({
            userId,
            standing: holders.has(userId) ? 'holder' : identities.has(userId) ? 'waiting' : 'blocked'
        }));
}

/** Ceux qui attendent la clé courante : ils y ont droit, ont une paire de clés, et pas d'exemplaire. */
export function waitingFor(
    state: SealedFeatureState,
    identities: ReadonlyMap<number, string>
): { userId: number; publicKey: string }[] {
    const holders = new Set(holdersOf(state));
    return [...state.entitled]
        .sort((a, b) => a - b)
        .flatMap((userId) => {
            const publicKey = identities.get(userId);
            return publicKey !== undefined && !holders.has(userId) ? [{ userId, publicKey }] : [];
        });
}

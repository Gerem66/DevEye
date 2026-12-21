import type { FeatureId, MemberKeyDeparture, MemberKeyLease, MemberKeyStanding } from '@deveye/types';

import type { Database } from '@/db';
import type { FeatureKeyRow, KeyDepartureRow, MemberKeyRow, SealedFeatureRow } from '@/db/repos/memberKeys';
import type { LiveTransport } from '@/live/hub';
import { grantsFor } from '@/features/_access';
import { moduleClientCells, moduleManifest } from '@/features/_sdk/register';

/**
 * Les clés des fonctionnalités d'un espace partagé passées de bout en bout,
 * vues du serveur : il range l'exemplaire scellé pour chaque membre, sans
 * savoir en ouvrir aucun, et tient le compte de qui a droit à quoi.
 *
 * Il ne renouvelle rien lui-même : quand un membre qui détenait une clé perd
 * le droit d'ouvrir la fonctionnalité, son exemplaire est retiré et son départ
 * noté. La clé est alors à renouveler, ce que fait le navigateur d'un membre
 * qui la détient et peut écrire, sous un bail qui passe à un autre quand le
 * premier s'arrête en chemin. Le même bail sert au retour sous la clé de
 * l'espace, quand ses membres retirent ce chiffrement.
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

/** Qui ouvre une fonctionnalité dans un espace, et qui parmi eux peut y écrire. */
export interface FeatureRights {
    members: Set<number>;
    writers: Set<number>;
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
): Promise<Map<string, FeatureRights>> {
    const out = new Map(
        features.map((feature): [string, FeatureRights] => [feature, { members: new Set(), writers: new Set() }])
    );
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
            const access = granted.features.get(feature as FeatureId);
            if (access === undefined) continue;
            out.get(feature)?.members.add(member.userId);
            if (access === 'write') out.get(feature)?.writers.add(member.userId);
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
    /** Ceux d'entre eux qui peuvent y écrire : eux seuls renouvellent la clé et rescellent. */
    writers: ReadonlySet<number>;
    /** Les départs que la clé courante n'a pas encore suivis : tant qu'il y en a, elle est à renouveler. */
    departed: KeyDepartureRow[];
    /** Ceux que son dernier renouvellement a suivis. */
    renewed: KeyDepartureRow[];
}

/** Ceux qui tiennent la clé courante et ont le droit d'ouvrir la fonctionnalité. */
export const holdersOf = (state: SealedFeatureState): number[] =>
    state.copies
        .filter((copy) => copy.key_id === state.current.id && state.entitled.has(copy.user_id))
        .map((copy) => copy.user_id);

/**
 * Ceux qui la tiennent sans plus en avoir le droit. Il n'y en a que lorsque
 * plus aucun membre ne la détient : leur exemplaire est alors gardé, seul
 * moyen de rouvrir ce qu'elle scelle si le droit leur est rendu.
 */
export const strandedOf = (state: SealedFeatureState): number[] =>
    state.copies
        .filter((copy) => copy.key_id === state.current.id && !state.entitled.has(copy.user_id))
        .map((copy) => copy.user_id);

/** La fonctionnalité repasse sous la clé de l'espace : sa clé ne fait plus que relire ce qui attend d'y passer. */
export const unsealingOf = (state: SealedFeatureState): boolean => state.row.unsealing_at !== null;

/** Depuis quand la clé est à renouveler ; `null` tant que tous ceux qui l'ont tenue ont encore le droit. */
export const renewalDueOf = (state: SealedFeatureState): number | null => state.departed[0]?.left_at ?? null;

/** Les clés d'avant, gardées le temps que ce qu'elles scellent passe sous la courante. */
export const retiringOf = (state: SealedFeatureState): FeatureKeyRow[] =>
    state.keys.filter((key) => key.state === 'retiring');

export const departureOf = (row: KeyDepartureRow): MemberKeyDeparture => ({
    userId: row.user_id,
    username: row.username,
    at: row.left_at
});

function sortDepartures(state: SealedFeatureState, rows: readonly KeyDepartureRow[]): void {
    const own = rows.filter((row) => row.feature === state.row.feature);
    state.departed = own.filter((row) => row.renewed_at === null);
    state.renewed = own.filter((row) => row.renewed_at !== null);
}

async function load(db: Db, workspaceId: number): Promise<SealedFeatureState[]> {
    const rows = await db.memberKeys.sealedFeatures(workspaceId);
    if (rows.length === 0) return [];
    const keys = await db.memberKeys.keys(workspaceId);
    const copies = await db.memberKeys.copies(workspaceId);
    const departures = await db.memberKeys.departures(workspaceId);
    const rights = await entitled(
        db,
        workspaceId,
        rows.map((row) => row.feature)
    );
    return rows.flatMap((row) => {
        const own = keys.filter((key) => key.feature === row.feature);
        // En retour sous la clé de l'espace, aucune n'est plus courante : la dernière posée est celle que les membres tiennent.
        const current =
            own.find((key) => key.state === 'current') ?? (row.unsealing_at === null ? undefined : own.at(-1));
        if (!current) return [];
        const ids = new Set(own.map((key) => key.id));
        const state: SealedFeatureState = {
            row,
            current,
            keys: own,
            copies: copies.filter((copy) => ids.has(copy.key_id)),
            entitled: rights.get(row.feature)?.members ?? new Set<number>(),
            writers: rights.get(row.feature)?.writers ?? new Set<number>(),
            departed: [],
            renewed: []
        };
        sortDepartures(state, departures);
        return [state];
    });
}

/**
 * L'état des fonctionnalités scellées d'un espace, une fois retirés les
 * exemplaires de qui n'a plus le droit de les ouvrir. Le départ de qui
 * détenait la clé courante est noté : il l'a eue en main, elle est à
 * renouveler. Celui à qui le droit est rendu avant ce renouvellement ne compte
 * plus : il relira tout de toute façon. Quand plus aucun membre ne la
 * détiendrait, ceux qui partent gardent leur exemplaire ({@link strandedOf}).
 * À appeler partout où un droit change ; les lectures le rappellent en filet.
 */
export async function reconcile(
    db: Db,
    workspaceId: number,
    now: number = nowSeconds()
): Promise<SealedFeatureState[]> {
    const states = await load(db, workspaceId);
    let noted = false;
    for (const state of states) {
        const feature = state.row.feature;
        const back = state.departed.flatMap((d) =>
            d.user_id !== null && state.entitled.has(d.user_id) ? [d.user_id] : []
        );
        if (back.length > 0) {
            await db.memberKeys.dropDepartures(workspaceId, feature, back);
            noted = true;
        }
        const gone = [...new Set(state.copies.filter((c) => !state.entitled.has(c.user_id)).map((c) => c.user_id))];
        if (gone.length === 0) continue;
        const held = new Set(state.copies.filter((c) => c.key_id === state.current.id).map((c) => c.user_id));
        const dropped = holdersOf(state).length > 0 ? gone : gone.filter((userId) => !held.has(userId));
        if (dropped.length > 0) {
            await db.memberKeys.removeCopies(
                workspaceId,
                state.keys.map((key) => key.id),
                dropped
            );
            state.copies = state.copies.filter((copy) => !dropped.includes(copy.user_id));
        }
        // Qui n'avait qu'une clé en retrait n'a rien tenu de ce qui se scelle aujourd'hui.
        for (const userId of gone) {
            if (!held.has(userId) || state.departed.some((d) => d.user_id === userId)) continue;
            await db.memberKeys.addDeparture(workspaceId, feature, userId, now);
            noted = true;
        }
    }
    if (noted) {
        const departures = await db.memberKeys.departures(workspaceId);
        for (const state of states) sortDepartures(state, departures);
    }
    return states;
}

/**
 * Les droits de l'espace viennent de changer. Qui n'ouvre plus une
 * fonctionnalité scellée perd ses exemplaires, et les détenteurs d'une clé
 * qu'un membre attend désormais, ou qui est à renouveler, l'apprennent : par
 * compte et non par salle, pour qu'un détenteur assis dans un autre espace
 * s'en charge aussi.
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
        states.flatMap((state) =>
            state.departed.length > 0 || waitingFor(state, identities).length > 0 ? holdersOf(state) : []
        )
    );
    for (const userId of holders) live.userChanged(userId, workspaceId, ['workspace'], null);
}

/**
 * Un compte va disparaître : son départ est noté partout où il détenait la clé
 * courante. Avant la suppression, qui emporte ses exemplaires et ne laisse du
 * départ que sa date.
 */
export async function markDeparture(db: Db, userId: number, now: number = nowSeconds()): Promise<void> {
    for (const workspaceId of await db.memberKeys.workspacesHeldBy(userId)) {
        for (const state of await load(db, workspaceId)) {
            if (holdersOf(state).includes(userId)) {
                await db.memberKeys.addDeparture(workspaceId, state.row.feature, userId, now);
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

/** Le temps laissé à un appareil entre deux étapes d'un renouvellement avant qu'un autre ne reprenne. */
const LEASE_MS = 5 * 60_000;

interface Lease {
    userId: number;
    sessionId: string;
    /** En millisecondes. */
    until: number;
}

const leases = new Map<string, Lease>();
const leaseId = (workspaceId: number, feature: string): string => `${workspaceId}:${feature}`;

export const leaseOf = (lease: Lease): MemberKeyLease => ({
    userId: lease.userId,
    until: Math.ceil(lease.until / 1000)
});

/** Le bail qui court sur la clé d'une fonctionnalité ; `null` quand personne n'y travaille. */
export function renewalLease(workspaceId: number, feature: string, now: number = Date.now()): Lease | null {
    const lease = leases.get(leaseId(workspaceId, feature));
    if (!lease) return null;
    if (now < lease.until) return lease;
    leases.delete(leaseId(workspaceId, feature));
    return null;
}

/**
 * Le bail sur la clé d'une fonctionnalité, pris ou prolongé pour cette
 * session : l'appareil qui le tient est seul à tirer la clé suivante et à
 * resceller. `mine` est faux quand celui d'une autre session court encore.
 */
export function takeRenewalLease(
    workspaceId: number,
    feature: string,
    userId: number,
    sessionId: string,
    now: number = Date.now()
): { mine: boolean; lease: Lease } {
    for (const [id, lease] of leases) {
        if (now >= lease.until) leases.delete(id);
    }
    const held = leases.get(leaseId(workspaceId, feature));
    if (held && held.sessionId !== sessionId) return { mine: false, lease: held };
    const lease = { userId, sessionId, until: now + LEASE_MS };
    leases.set(leaseId(workspaceId, feature), lease);
    return { mine: true, lease };
}

/** Prolonge le bail de cette session. Faux quand elle ne le tient pas, ou plus. */
export function keepRenewalLease(
    workspaceId: number,
    feature: string,
    sessionId: string,
    now: number = Date.now()
): boolean {
    const lease = renewalLease(workspaceId, feature, now);
    if (lease?.sessionId !== sessionId) return false;
    lease.until = now + LEASE_MS;
    return true;
}

/** Rend le bail. Sans `sessionId`, quel qu'en soit le tenant : ce que fait le temps quand son onglet s'est fermé. */
export function releaseRenewalLease(workspaceId: number, feature: string, sessionId?: string): void {
    const lease = leases.get(leaseId(workspaceId, feature));
    if (lease && (sessionId === undefined || lease.sessionId === sessionId)) {
        leases.delete(leaseId(workspaceId, feature));
    }
}

export function resetRenewalLeasesForTest(): void {
    leases.clear();
}

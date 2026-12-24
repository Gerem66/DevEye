import { randomBytes } from 'node:crypto';

import {
    cellCipher,
    cellContext,
    CryptoFailure,
    importHeldKey,
    openSealed,
    sealedKid,
    webCryptoProvider,
    type AesKey,
    type CellCipher
} from '@deveye/types/crypto';
import { STALE_KEY_DETAILS } from '@deveye/types';
import type { FeatureClientCell } from '@deveye/types/sdk/server';

import type { Database } from '@/db';
import type { Queryable } from '@/db/pool';
import { FeatureError } from '@/features/_define';
import { logger } from '@/logger';
import { listClientKeys, listWorkspaceClientKeys } from './clientKeys';
import type Encryption from './Encryption';
import { SecretKeyService } from './SecretKeyService';
import { createOpenCipher, createUngatedSessionCipher, type Cipher } from './SecureStore';

/**
 * L'étage navigateur, vu du serveur : des cellules que l'appareil scelle, et
 * que le serveur range sans les lire. Il ne les ouvre que là où il garde une
 * copie de la clé (un espace partagé, un compte sans chiffrement par mot de
 * passe).
 *
 * Les modules déclarent leurs colonnes (`FeatureServer.clientTier`) ; tout ce
 * qui suit se fait d'après cette seule déclaration : amener à l'étage les
 * cellules restées sous celui d'où elles viennent, faire resceller par
 * l'appareil celles d'une clé en retrait, et dire à l'export ce qu'il peut
 * ouvrir.
 */

/** Une cellule déclarée, et le module qui la déclare. */
export interface ClientCell extends FeatureClientCell {
    feature: string;
}

/** L'espace dont on regarde l'étage. */
export interface TierScope {
    id: number;
    kind: 'personal' | 'shared';
    ownerUserId: number;
}

/** Les clés de l'étage d'un espace, telles que le serveur les connaît. */
export interface TierKeys {
    /** Le rang sous lequel sceller ; `null` tant que l'appareil d'un compte chiffré n'a pas tiré sa clé. */
    current: number | null;
    /** Tous les rangs qui existent, ceux en retrait compris. */
    kids: ReadonlySet<number>;
    /** Les clés que le serveur garde. */
    held: ReadonlyMap<number, AesKey>;
    /**
     * Le compte a un code de récupération, et sa clé courante n'a pas de copie
     * sous lui : ce qu'on y scellerait partirait avec un mot de passe oublié.
     */
    uncovered: boolean;
}

const provider = webCryptoProvider();

type Value = string | number;

/**
 * Les clés de l'étage d'un espace : celles de l'espace s'il est partagé, celles
 * de son propriétaire sinon. Là où le serveur doit en garder une et n'en a pas,
 * il la tire.
 */
export async function tierKeysOf(db: Database, crypt: Encryption, scope: TierScope): Promise<TierKeys> {
    let listed: readonly { kid: number; state: 'current' | 'retiring'; held: string | null }[];
    let uncovered = false;
    if (scope.kind === 'shared') listed = await listWorkspaceClientKeys(db, crypt, scope.id);
    else {
        const secrets = new SecretKeyService(db, crypt);
        const row = await secrets.ensureRow(scope.ownerUserId);
        const own = await listClientKeys(db, crypt, scope.ownerUserId, secrets.isPasswordWrapped(row));
        const current = own.find((k) => k.state === 'current');
        uncovered =
            secrets.recoveryKdfOf(row) !== null &&
            current !== undefined &&
            current.wrapped !== null &&
            !current.recoveryCopy;
        listed = own;
    }
    const held = new Map<number, AesKey>();
    for (const key of listed) {
        if (key.held !== null) held.set(key.kid, await importHeldKey(provider, key.held));
    }
    return {
        current: listed.find((k) => k.state === 'current')?.kid ?? null,
        kids: new Set(listed.map((k) => k.kid)),
        held,
        uncovered
    };
}

/**
 * Les clés de l'étage d'une fonctionnalité dans un espace : celles de l'espace
 * ({@link tierKeysOf}), sauf là où elle est scellée de bout en bout. Sa clé
 * courante est alors celle que ses membres se transmettent, que le serveur ne
 * garde pas ; celles de l'espace n'y servent plus qu'à relire ce qui attend
 * d'être rescellé. Quand elle repasse sous la clé de l'espace, c'est l'inverse :
 * plus aucune clé des membres n'est courante, et elles ne font que relire.
 */
export async function featureTierKeysOf(
    db: Database,
    crypt: Encryption,
    scope: TierScope,
    feature: string
): Promise<TierKeys> {
    const keys = await tierKeysOf(db, crypt, scope);
    if (scope.kind !== 'shared') return keys;
    const sealed = (await db.memberKeys.keys(scope.id)).filter((k) => k.feature === feature);
    if (sealed.length === 0) return keys;
    return {
        current: sealed.find((k) => k.state === 'current')?.kid ?? keys.current,
        kids: new Set([...keys.kids, ...sealed.map((k) => k.kid)]),
        held: keys.held,
        uncovered: false
    };
}

/** Le chiffre d'une fonctionnalité sous la clé courante, quand le serveur la garde ; `null` sinon. */
export function heldCipher(keys: TierKeys, feature: string): CellCipher | null {
    if (keys.current === null || !keys.held.has(keys.current)) return null;
    return cellCipher(provider, feature, { current: keys.current, keys: keys.held });
}

/** Une cellule ouverte par une clé que le serveur garde ; `null` s'il ne la garde pas, ou si elle ne s'ouvre pas. */
export async function openHeld(keys: TierKeys, cell: ClientCell, blob: string): Promise<string | null> {
    try {
        return await openSealed(
            provider,
            (kid) => keys.held.get(kid) ?? null,
            blob,
            cellContext(cell.feature, cell.label)
        );
    } catch (e) {
        if (e instanceof CryptoFailure) return null;
        throw e;
    }
}

/** La clé sous laquelle l'étage scelle, et si le serveur en garde une copie : ce que `ctx.clientTier.current` rend. */
export const currentOf = (keys: TierKeys): { kid: number | null; held: boolean } => ({
    kid: keys.current,
    held: keys.current !== null && keys.held.has(keys.current)
});

/** Le serveur garde-t-il de quoi ouvrir cette cellule ? */
export function isHeld(keys: TierKeys, blob: string): boolean {
    const kid = sealedKid(blob);
    return kid !== null && keys.held.has(kid);
}

/**
 * Lève si `blob` n'est pas une cellule scellée sous la clé courante de l'étage,
 * ou si cette clé attend encore sa copie sous le code de récupération du
 * compte. L'appareil relit ses clés sur ce refus : il y trouve le code à noter.
 */
export function assertFresh(keys: TierKeys, blob: string): void {
    const kid = sealedKid(blob);
    if (kid === null) throw new FeatureError('validation', 'Ce contenu n’est pas chiffré par le navigateur');
    if (kid !== keys.current) {
        throw new FeatureError('conflict', 'Les clés de chiffrement ont changé : réessayez', STALE_KEY_DETAILS);
    }
    if (keys.uncovered) {
        throw new FeatureError(
            'conflict',
            'Votre code de récupération ne couvre pas encore votre clé de chiffrement : réessayez, un code neuf vous sera proposé',
            STALE_KEY_DETAILS
        );
    }
}

const quoted = (name: string): string => `\`${name}\``;
const columnOf = (cell: ClientCell): string => quoted(cell.column);
const keysOf = (cell: ClientCell): string => cell.key.map(quoted).join(', ');
const marks = (cell: ClientCell): string => cell.key.map(() => '?').join(', ');

/** Les lignes d'un espace dont la cellule porte quelque chose. Un `?` : l'espace. */
const inScope = (cell: ClientCell): string =>
    `${quoted(cell.workspace ?? 'workspace_id')} = ? AND ${columnOf(cell)} <> ''${cell.where ? ` AND (${cell.where})` : ''}`;

/** Une cellule de l'étage se reconnaît à son préfixe : un blob des étages du serveur n'a pas de point. */
const SEALED = 'S1.%';
const under = (kid: number): string => `S1.${kid}.%`;

async function count(q: Queryable, cell: ClientCell, workspaceId: number, like: string, pattern: string) {
    const r = await q.query<{ n: number | string }>(
        `SELECT COUNT(*) AS n FROM ${quoted(cell.table)} WHERE ${inScope(cell)} AND ${columnOf(cell)} ${like} ?`,
        [workspaceId, pattern]
    );
    return Number(r.rows[0]?.n ?? 0);
}

/** Combien de cellules restent sous cette clé dans l'espace. */
export async function remainingUnder(
    q: Queryable,
    cells: readonly ClientCell[],
    workspaceId: number,
    kid: number
): Promise<number> {
    let total = 0;
    for (const cell of cells) total += await count(q, cell, workspaceId, 'LIKE', under(kid));
    return total;
}

/**
 * Ce qui n'est pas sous la clé courante dans l'espace : les cellules restées
 * sous l'étage d'où elles viennent, et celles d'une clé en retrait. Une
 * cellule scellée sous une clé qui n'existe plus n'attend rien : elle est
 * perdue.
 */
export async function pendingCells(
    q: Queryable,
    cells: readonly ClientCell[],
    workspaceId: number,
    keys: TierKeys
): Promise<{ legacy: number; stale: number }> {
    let legacy = 0;
    let stale = 0;
    for (const cell of cells) {
        if (cell.from) legacy += await count(q, cell, workspaceId, 'NOT LIKE', SEALED);
        for (const kid of keys.kids) {
            if (kid !== keys.current) stale += await count(q, cell, workspaceId, 'LIKE', under(kid));
        }
    }
    return { legacy, stale };
}

const cellName = (cell: ClientCell): string => `${cell.feature}.${cell.table}.${cell.column}`;

const plainValue = (value: unknown): Value => (typeof value === 'number' ? value : String(value));

const encode = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');

function decode(text: string): unknown {
    try {
        return JSON.parse(Buffer.from(text, 'base64url').toString('utf8'));
    } catch {
        return null;
    }
}

const isValues = (value: unknown): value is Value[] =>
    Array.isArray(value) && value.every((v) => typeof v === 'string' || typeof v === 'number');

/** La référence d'une cellule : son module, sa colonne et sa ligne. Opaque pour l'appareil. */
const refOf = (cell: ClientCell, key: readonly Value[]): string => encode([cellName(cell), ...key]);

function cellOfRef(cells: readonly ClientCell[], ref: string): { cell: ClientCell; key: Value[] } {
    const parsed = decode(ref);
    const cell = isValues(parsed) ? cells.find((c) => cellName(c) === parsed[0]) : undefined;
    if (!cell || !isValues(parsed) || parsed.length !== cell.key.length + 1) {
        throw new FeatureError('validation', 'Cellule inconnue');
    }
    return { cell, key: parsed.slice(1) };
}

/** Les fonctionnalités dont ces références désignent des cellules. */
export const featuresOfRefs = (cells: readonly ClientCell[], refs: readonly string[]): string[] => [
    ...new Set(refs.map((ref) => cellOfRef(cells, ref).cell.feature))
];

interface Cursor {
    cell: string;
    key: Value[];
}

function cursorOf(cells: readonly ClientCell[], after: string | undefined): Cursor | null {
    if (after === undefined) return null;
    const parsed = decode(after) as Partial<Cursor> | null;
    if (!parsed || typeof parsed.cell !== 'string' || !isValues(parsed.key)) {
        throw new FeatureError('validation', 'Reprise inconnue');
    }
    if (!cells.some((c) => cellName(c) === parsed.cell)) throw new FeatureError('validation', 'Reprise inconnue');
    return { cell: parsed.cell, key: parsed.key };
}

const READ_ROWS = 100;

/**
 * Parcourt, cellule déclarée après cellule déclarée, les lignes d'un espace
 * que `condition` retient, dans l'ordre de leur clé, à partir de `after`.
 * `visit` rend `false` pour s'arrêter : la reprise désigne alors la ligne
 * qu'il vient de voir.
 */
async function walk(
    q: Queryable,
    cells: readonly ClientCell[],
    workspaceId: number,
    condition: { like: 'LIKE' | 'NOT LIKE'; pattern: string },
    after: Cursor | null,
    visit: (cell: ClientCell, key: Value[], value: string) => Promise<boolean>
): Promise<string | null> {
    let from = after;
    for (const cell of cells) {
        if (from && from.cell !== cellName(cell)) continue;
        let last = from?.key.length === cell.key.length ? from.key : null;
        from = null;
        for (;;) {
            const r = await q.query<Record<string, unknown>>(
                `SELECT ${keysOf(cell)}, ${columnOf(cell)} FROM ${quoted(cell.table)}
                  WHERE ${inScope(cell)} AND ${columnOf(cell)} ${condition.like} ?${last ? ` AND (${keysOf(cell)}) > (${marks(cell)})` : ''}
                  ORDER BY ${keysOf(cell)} LIMIT ${READ_ROWS}`,
                [workspaceId, condition.pattern, ...(last ?? [])]
            );
            for (const row of r.rows) {
                last = cell.key.map((column) => plainValue(row[column]));
                if (!(await visit(cell, last, String(row[cell.column])))) {
                    return encode({ cell: cellName(cell), key: last } satisfies Cursor);
                }
            }
            if (r.rows.length < READ_ROWS) break;
        }
    }
    return null;
}

export interface StaleCell {
    ref: string;
    feature: string;
    label: string;
    plain: string | null;
    sealed: string | null;
}

/** Une page tient dans une trame : les signatures d'un compte pèsent jusqu'à 400 Ko chacune. */
const PAGE_CELLS = 400;
const PAGE_CHARS = 3_000_000;

/**
 * Une page de ce que l'appareil doit sceller sous la clé courante. Une
 * cellule restée sous un étage du serveur est ouverte ici, une dernière fois :
 * `legacy` rend le chiffre de cet étage, et lève `locked` quand la session
 * l'est. Une cellule qui ne s'ouvre pas est passée.
 */
export async function stalePage(
    q: Queryable,
    cells: readonly ClientCell[],
    workspaceId: number,
    keys: TierKeys,
    legacy: (from: 'server' | 'session') => Cipher,
    after: string | undefined
): Promise<{ cells: StaleCell[]; next: string | null }> {
    if (keys.current === null) return { cells: [], next: null };
    const out: StaleCell[] = [];
    let chars = 0;
    const next = await walk(
        q,
        cells,
        workspaceId,
        { like: 'NOT LIKE', pattern: under(keys.current) },
        cursorOf(cells, after),
        async (cell, key, value) => {
            const kid = sealedKid(value);
            let plain: string | null = null;
            if (kid !== null) {
                if (!keys.kids.has(kid)) return true;
            } else {
                if (!cell.from) return true;
                try {
                    plain = await legacy(cell.from).decrypt(value);
                } catch (e) {
                    if (e instanceof FeatureError && e.code === 'locked') throw e;
                    return true;
                }
            }
            out.push({
                ref: refOf(cell, key),
                feature: cell.feature,
                label: cell.label,
                plain,
                sealed: kid === null ? null : value
            });
            chars += value.length;
            return out.length < PAGE_CELLS && chars < PAGE_CHARS;
        }
    );
    return { cells: out, next };
}

/**
 * Pose les cellules rescellées par l'appareil. Une cellule déjà sous la clé
 * courante est laissée : quelqu'un l'a réécrite depuis, et sa version vaut.
 */
export async function resealCells(
    q: Queryable,
    cells: readonly ClientCell[],
    workspaceId: number,
    keys: TierKeys,
    sent: readonly { ref: string; sealed: string }[]
): Promise<number> {
    if (keys.current === null) throw new FeatureError('conflict', 'Les clés de chiffrement ont changé : réessayez');
    let written = 0;
    for (const { ref, sealed } of sent) {
        assertFresh(keys, sealed);
        const { cell, key } = cellOfRef(cells, ref);
        const r = await q.query(
            `UPDATE ${quoted(cell.table)} SET ${columnOf(cell)} = ?
              WHERE ${inScope(cell)} AND (${keysOf(cell)}) = (${marks(cell)}) AND ${columnOf(cell)} NOT LIKE ?`,
            [sealed, workspaceId, ...key, under(keys.current)]
        );
        written += r.rowCount;
    }
    return written;
}

/** Le temps, pour l'appareil, de sceller une page et de la renvoyer. */
const TICKET_MS = 5 * 60_000;
const TICKETS_PER_SESSION = 16;

interface ResealTicket {
    userId: number;
    sessionId: string;
    refs: Set<string>;
    expiresAt: number;
}

const tickets = new Map<string, ResealTicket>();

/**
 * Le droit de resceller les cellules d'une page, et elles seules, donné à la
 * session qui vient de les lire déverrouillée. Sans lui, une session
 * verrouillée pourrait écraser ce qu'elle ne sait pas lire.
 */
export function issueResealTicket(
    userId: number,
    sessionId: string,
    refs: readonly string[],
    now = Date.now()
): string {
    let mine = 0;
    for (const [token, ticket] of tickets) {
        if (now >= ticket.expiresAt) tickets.delete(token);
        else if (ticket.sessionId === sessionId) mine += 1;
    }
    if (mine >= TICKETS_PER_SESSION) {
        for (const [token, ticket] of tickets) {
            if (ticket.sessionId === sessionId) {
                tickets.delete(token);
                break;
            }
        }
    }
    const token = randomBytes(24).toString('base64url');
    tickets.set(token, { userId, sessionId, refs: new Set(refs), expiresAt: now + TICKET_MS });
    return token;
}

/** Retire du ticket les cellules qu'il couvre ; lève si l'une d'elles n'en est pas, ou s'il n'est pas à cette session. */
export function redeemResealTicket(
    token: string,
    userId: number,
    sessionId: string,
    refs: readonly string[],
    now = Date.now()
): void {
    const ticket = tickets.get(token);
    if (!ticket || ticket.userId !== userId || ticket.sessionId !== sessionId || now >= ticket.expiresAt) {
        throw new FeatureError('conflict', 'Cette conversion a expiré : elle reprendra au prochain déverrouillage');
    }
    if (new Set(refs).size !== refs.length || !refs.every((ref) => ticket.refs.has(ref))) {
        throw new FeatureError('forbidden', 'Ces cellules ne font pas partie de la page lue');
    }
    for (const ref of refs) ticket.refs.delete(ref);
    if (ticket.refs.size === 0) tickets.delete(token);
}

export function resetResealTicketsForTest(): void {
    tickets.clear();
}

export interface ExportCell {
    cell: ClientCell;
    key: Value[];
    sealed: string;
}

/**
 * Une page des cellules de l'espace que le serveur ne sait pas ouvrir : ce
 * que l'export du compte laisse au navigateur.
 */
export async function unheldPage(
    q: Queryable,
    cells: readonly ClientCell[],
    workspaceId: number,
    keys: TierKeys,
    after: string | undefined
): Promise<{ cells: ExportCell[]; next: string | null }> {
    const out: ExportCell[] = [];
    let chars = 0;
    const next = await walk(
        q,
        cells,
        workspaceId,
        { like: 'LIKE', pattern: SEALED },
        cursorOf(cells, after),
        async (cell, key, value) => {
            if (isHeld(keys, value) || sealedKid(value) === null) return true;
            out.push({ cell, key, sealed: value });
            chars += value.length;
            return out.length < PAGE_CELLS && chars < PAGE_CHARS;
        }
    );
    return { cells: out, next };
}

/** Le nom, dans `_data_steps`, de la conversion d'une colonne au démarrage. */
const stepOf = (cell: ClientCell): string => `${cell.feature}/client-tier:${cell.table}.${cell.column}`;

export interface ConversionTally {
    converted: number;
    /** Les cellules qui ne s'ouvrent pas, laissées telles quelles. */
    unreadable: number;
    /** Les espaces dont le serveur ne garde pas la clé : leur appareil s'en charge. */
    leftToDevices: number;
}

/**
 * Amène à l'étage navigateur les cellules d'une colonne restées sous un étage
 * du serveur, partout où le serveur garde la clé : il lit des deux côtés. Les
 * espaces personnels des comptes chiffrés par mot de passe restent à leur
 * appareil, qui s'en charge au premier déverrouillage, comme une fonctionnalité
 * scellée de bout en bout reste à celui d'un membre qui en détient la clé.
 * `only` borne la passe à ces espaces.
 *
 * Une clé d'espace qui ne s'ouvre pas lève ; une cellule qui ne s'ouvre pas est
 * laissée et comptée. Rejouable : ce qui est converti ne l'est pas deux fois.
 */
export async function convertHeldCell(
    db: Database,
    crypt: Encryption,
    cell: ClientCell,
    only?: readonly number[]
): Promise<ConversionTally> {
    const tally: ConversionTally = { converted: 0, unreadable: 0, leftToDevices: 0 };
    const from = cell.from;
    if (!from) return tally;
    const q = db.queryable;
    const spaces = await q.query<{ id: number }>(
        `SELECT DISTINCT ${quoted(cell.workspace ?? 'workspace_id')} AS id FROM ${quoted(cell.table)}
          WHERE ${columnOf(cell)} <> '' AND ${columnOf(cell)} NOT LIKE ?${cell.where ? ` AND (${cell.where})` : ''}`,
        [SEALED]
    );
    for (const { id } of spaces.rows) {
        if (only && !only.includes(Number(id))) continue;
        const workspace = await db.workspaces.findById(Number(id));
        if (!workspace) continue;
        const scope: TierScope = { id: workspace.id, kind: workspace.kind, ownerUserId: workspace.owner_user_id };
        const cipher = heldCipher(await featureTierKeysOf(db, crypt, scope, cell.feature), cell.feature);
        let source: Cipher | null;
        try {
            source =
                from === 'server'
                    ? createOpenCipher(db, crypt, workspace.id)
                    : await createUngatedSessionCipher(db, crypt, workspace);
            // Une clé d'espace qui ne s'ouvre pas doit lever ici, pas faire passer chaque cellule pour illisible.
            if (cipher && source) await source.encrypt('');
        } catch (cause) {
            throw new Error(`espace ${workspace.id} : ${(cause as Error).message}`, { cause });
        }
        if (!cipher || !source) {
            tally.leftToDevices += 1;
            continue;
        }
        const opened = source;
        await walk(q, [cell], workspace.id, { like: 'NOT LIKE', pattern: SEALED }, null, async (_, key, value) => {
            const plain = await opened.tryDecrypt(value);
            if (plain === null) {
                tally.unreadable += 1;
                return true;
            }
            const sealed = await cipher.seal(plain, cell.label);
            const r = await q.query(
                `UPDATE ${quoted(cell.table)} SET ${columnOf(cell)} = ?
                  WHERE ${inScope(cell)} AND (${keysOf(cell)}) = (${marks(cell)}) AND ${columnOf(cell)} = ?`,
                [sealed, workspace.id, ...key, value]
            );
            tally.converted += r.rowCount;
            return true;
        });
    }
    return tally;
}

/**
 * Au démarrage, une fois par colonne déclarée : {@link convertHeldCell} sur
 * tous les espaces. Une clé d'espace qui ne s'ouvre pas arrête le démarrage.
 */
export async function convertHeldCells(db: Database, crypt: Encryption, cells: readonly ClientCell[]): Promise<void> {
    const applied = new Set(await db.dataSteps.applied());
    for (const cell of cells) {
        if (!cell.from || applied.has(stepOf(cell))) continue;
        const started = Date.now();
        let tally: ConversionTally;
        try {
            tally = await convertHeldCell(db, crypt, cell);
        } catch (cause) {
            throw new Error(`Étape de données ${stepOf(cell)} : ${(cause as Error).message}`, { cause });
        }
        await db.dataSteps.record(stepOf(cell));
        const report = { step: stepOf(cell), ms: Date.now() - started, ...tally };
        if (tally.unreadable > 0) {
            logger.warn(report, 'Étage navigateur : des cellules ne s’ouvrent pas, laissées telles quelles');
        } else logger.info(report, 'Étage navigateur : colonne convertie là où le serveur garde la clé');
    }
}

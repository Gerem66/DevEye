import {
    cellCipher,
    CryptoFailure,
    sealedKid,
    type AesKey,
    type CellCipher,
    type CellKeys,
    type CryptoProvider
} from '@deveye/types/crypto';
import type { ClientCipher, ClientKeyProtection, ClientKeyStatus } from '@deveye/types/sdk/client';

import type { KeyAgent } from './keyAgent';
import {
    distributeMemberKeys,
    openFeatureKeys,
    renewSealedFeature,
    type AdmitKeys,
    type DueRenewal,
    type MemberKeyConnection,
    type MemberKeyView,
    type RenewalOutcome
} from './memberKeys';
import { RecoveryCodePendingError } from './recoveryCover';
import type { Keyring } from './ring';
import { settleAccountTier, type SettleConnection } from './settle';

/** L'étage de l'espace actif, ou celui du compte quel que soit l'espace affiché. */
export type CipherScope = 'workspace' | 'account';

/** Où en est l'onglet avec la clé d'une fonctionnalité, et le chiffre qu'il tient déjà. */
export interface KeyLook {
    status: ClientKeyStatus;
    /** `null` tant que l'état n'est pas `ready`. */
    cipher: ClientCipher | null;
}

type Unavailable = Extract<ClientKeyStatus, { state: 'waiting' | 'blocked' }>;

/** Aucun geste de cet onglet n'ouvrira la clé : un membre doit la transmettre, ou le compte ne peut pas la recevoir. */
export class ClientKeyUnavailableError extends Error {
    readonly status: Unavailable;
    constructor(status: Unavailable) {
        super(
            status.state === 'waiting'
                ? 'La clé de ce contenu ne vous a pas encore été transmise.'
                : 'La clé de ce contenu ne peut pas être ouverte depuis ce compte.'
        );
        this.name = 'ClientKeyUnavailableError';
        this.status = status;
    }
}

export interface CipherSource {
    /** Lève {@link ClientKeyUnavailableError} quand la clé attend un autre membre, ou ne peut pas être confiée à ce compte. */
    cipher(feature: string, scope: CipherScope): Promise<ClientCipher>;
    /** Sans rien demander : `null` quand il faudrait le mot de passe, ou la clé d'un autre membre. */
    peek(feature: string, scope: CipherScope): Promise<ClientCipher | null>;
    /** Sans rien demander non plus, avec ce qui manque quand le chiffre n'est pas là. */
    look(feature: string, scope: CipherScope): Promise<KeyLook>;
    /**
     * Le chiffre du compte d'une instance qui n'est pas l'active, pour sceller
     * ce qui arrive dans son espace personnel depuis ici. `unlock` ouvre
     * l'invite de cette instance quand l'onglet n'a pas ses clés.
     */
    accountOn(instanceId: number | null, feature: string, unlock: () => Promise<void>): Promise<ClientCipher>;
    /**
     * L'onglet vient de recevoir des clés : amène l'espace personnel sous la
     * clé courante sans attendre qu'un module le demande. Une clé en retrait
     * que le serveur garde ne lui reste ainsi que le temps de cette passe.
     */
    warm(): void;
    /**
     * Le mot de passe vient d'ouvrir la paire de clés du compte : l'onglet
     * transmet aux membres qui les attendent les clés qu'il détient.
     */
    adopted(instanceId: number | null, ring: Keyring): void;
    /**
     * Les membres, les rôles ou les clés de l'espace ont changé : ce que
     * l'onglet en savait ne vaut plus, et quelqu'un attend peut-être une clé,
     * ou une clé son renouvellement.
     */
    workspaceChanged(): void;
    /**
     * Le serveur vient de refuser une cellule scellée sous une clé qui n'est
     * plus la courante, ou quelqu'un demande à reprendre une clé : l'onglet
     * relit ses clés, et ce qu'une passe avait laissé se retente.
     */
    reread(): Promise<void>;
    /** Prévenu chaque fois que ce que {@link CipherSource.look} répondrait a pu changer. */
    subscribe(fn: () => void): () => void;
}

export interface CipherDeps {
    provider: () => Promise<CryptoProvider>;
    agent: Pick<KeyAgent, 'keyring' | 'peek' | 'workspaceKeyring' | 'rereadWorkspaces' | 'refresh' | 'held'>;
    activeInstance: () => number | null;
    /** L'espace actif : seul un espace partagé a des clés à lui. */
    activeWorkspace: () => { id: number; kind: 'personal' | 'shared' } | null;
    connectionFor: (instanceId: number | null) => (SettleConnection & MemberKeyConnection) | null;
    /**
     * Le compte a un code de récupération qui ne couvre pas encore ces clés :
     * ce qu'on scellerait dessous serait perdu avec un mot de passe oublié.
     * L'onglet ne rend pas de chiffre d'ici là.
     */
    recoveryLags: (instanceId: number | null, ring: Keyring) => Promise<boolean>;
    /**
     * Fait noter au compte de l'instance active un code de récupération qui
     * couvre ces clés, et les rend relues. Lève quand il ne l'a pas noté.
     */
    coverRecovery: (instanceId: number | null, ring: Keyring) => Promise<Keyring>;
    /** La fonctionnalité peut être scellée de bout en bout dans un espace partagé : les autres n'ont rien à relire. */
    sealable: (feature: string) => boolean;
    /** Le compte de l'instance active est chiffré par mot de passe : son déverrouillage lui donne une paire de clés. */
    passwordEncryption: () => boolean;
    /** Ceux pour qui ce compte accepte de sceller : sa liste des clés connues en décide (`pins.ts`). */
    admit: <T extends { userId: number; publicKey: string }>(
        instanceId: number | null,
        ring: Keyring,
        members: readonly T[]
    ) => Promise<T[]>;
    /**
     * Cet onglet vient de changer ce que le serveur tient des clés des
     * membres : une clé transmise (`null`), ou celle d'une fonctionnalité
     * renouvelée, ses cellules rescellées. Les autres onglets l'apprennent du
     * serveur.
     */
    changed?: (feature: string | null) => void;
    now?: () => number;
    /** Rappelle `fn` dans `ms` millisecondes ; rend de quoi l'annuler. */
    later?: (fn: () => void, ms: number) => () => void;
    /**
     * Lance `run` si aucun autre onglet de ce navigateur ne tient déjà `name`,
     * et rend `null` sinon : ils partagent la session, donc le bail du serveur
     * ne les départage pas.
     */
    exclusive?: <T>(name: string, run: () => Promise<T>) => Promise<T | null>;
}

/**
 * Quand revenir voir une clé qu'un autre appareil renouvelle : à l'échéance de
 * son bail, bornée des deux côtés pour qu'une horloge décalée ne fasse ni
 * marteler le serveur ni attendre sans fin.
 */
const LOOK_AGAIN_FLOOR_MS = 15_000;
const LOOK_AGAIN_CEILING_MS = 5 * 60_000 + 1000;

interface Outcome {
    settled: boolean;
    /** Le serveur garde encore une clé en retrait. */
    draining: boolean;
}

const LOCKED: KeyLook = { status: { state: 'locked' }, cipher: null };
/**
 * Une clé du compte partie avec un mot de passe oublié n'a rien scellé : aucun
 * chiffre n'est rendu sur une clé que le code de récupération ne couvre pas.
 */
const NONE_LOST: ReadonlySet<number> = new Set();
const blocked = (reason: Extract<ClientKeyStatus, { state: 'blocked' }>['reason']): KeyLook => ({
    status: { state: 'blocked', reason },
    cipher: null
});

/**
 * Le chiffre de l'étage navigateur, tel qu'un module le reçoit : sous les clés
 * de l'espace partagé actif, ou sous celles du compte.
 *
 * Avant de rendre celui du compte, ce navigateur finit d'amener son espace
 * personnel sous la clé courante : un module ne lit que des cellules qu'il
 * sait ouvrir.
 *
 * Aucun chiffre n'est rendu sur des clés que le code de récupération du compte
 * ne couvre pas encore : un mot de passe oublié emporterait ce qu'on y
 * scellerait. Qui le demande se voit d'abord proposer de noter un code neuf ;
 * qui ne fait que regarder trouve l'étage verrouillé.
 *
 * Dans un espace partagé, le serveur garde la clé, sauf pour une
 * fonctionnalité scellée de bout en bout : sa clé est alors celle que ses
 * membres se transmettent, ouverte par la paire de clés du compte. Celles de
 * l'espace n'y servent plus qu'à relire ce qui attend d'être rescellé.
 */
export function createCipherSource(deps: CipherDeps): CipherSource {
    const running = new WeakMap<Keyring, Promise<Outcome>>();
    const known = new WeakMap<Keyring, Outcome>();
    const listeners = new Set<() => void>();
    const emit = (): void => {
        for (const fn of listeners) fn();
    };

    function settle(instanceId: number | null, ring: Keyring): Promise<Outcome> {
        const done = known.get(ring);
        if (done) return Promise.resolve(done);
        let task = running.get(ring);
        if (!task) {
            task = (async (): Promise<Outcome> => {
                const conn = deps.connectionFor(instanceId);
                if (!conn) return { settled: false, draining: ring.draining };
                try {
                    if (await deps.recoveryLags(instanceId, ring)) return { settled: false, draining: ring.draining };
                    const { settled, dropped } = await settleAccountTier(await deps.provider(), conn, ring);
                    if (dropped > 0) void deps.agent.refresh(instanceId).catch(() => {});
                    return { settled, draining: ring.draining && dropped < ring.retiring.length };
                } catch {
                    // Une passe qui échoue ne ferme pas le coffre : elle reprendra à la demande suivante.
                    return { settled: false, draining: ring.draining };
                }
            })();
            running.set(ring, task);
            void task.then((outcome) => {
                running.delete(ring);
                if (outcome.settled) {
                    known.set(ring, outcome);
                    emit();
                }
            });
        }
        return task;
    }

    function build(cells: CellCipher, protection: ClientKeyProtection, lost: ReadonlySet<number>): ClientCipher {
        return {
            seal: cells.seal,
            open: cells.open,
            tryOpen: cells.tryOpen,
            isLost: (blob) => {
                const kid = sealedKid(blob);
                return kid !== null && lost.has(kid);
            },
            protection
        };
    }

    const ready = (
        cells: CellCipher,
        protection: ClientKeyProtection,
        rotating: boolean,
        lost: ReadonlySet<number>
    ): KeyLook => ({
        status: { state: 'ready', protection, kid: cells.kid, rotating },
        cipher: build(cells, protection, lost)
    });

    function accountLook(provider: CryptoProvider, feature: string, ring: Keyring, outcome?: Outcome): KeyLook {
        const quiet = outcome?.settled === true && !outcome.draining;
        const cells = cellCipher(provider, feature, ring);
        return ring.held
            ? ready(cells, 'escrowed', false, NONE_LOST)
            : ready(cells, quiet ? 'zeroKnowledge' : 'escrowed', !quiet, NONE_LOST);
    }

    // ── Les fonctionnalités scellées de bout en bout d'un espace partagé ──

    const views = new Map<string, Promise<MemberKeyView>>();
    const opened = new WeakMap<Keyring, Map<string, Promise<ReadonlyMap<number, AesKey>>>>();
    const passes = new Map<string, Promise<boolean>>();
    /** Ce qu'une passe a laissé derrière elle : le même reste ne se retente pas. */
    const attempted = new Map<string, string>();
    /** Le rang de la clé courante de chaque fonctionnalité scellée, tel que l'onglet l'a vu en dernier. */
    const seenKids = new Map<string, number>();
    const leftover = (stale: number, renewalDue: number | null): string => `${stale}:${renewalDue ?? ''}`;
    let handing: Promise<void> = Promise.resolve();
    let waking: { at: number; cancel: () => void } | null = null;
    const now = deps.now ?? Date.now;
    const later =
        deps.later ??
        ((fn: () => void, ms: number) => {
            const timer = setTimeout(fn, ms);
            return () => clearTimeout(timer);
        });

    /** Un autre appareil tient le bail sur une clé : l'onglet y revient quand il a couru. */
    function lookAgainAt(until: number): void {
        const wait = Math.min(Math.max(until * 1000 - now(), LOOK_AGAIN_FLOOR_MS), LOOK_AGAIN_CEILING_MS);
        const at = now() + wait;
        if (waking && waking.at <= at) return;
        waking?.cancel();
        waking = {
            at,
            cancel: later(() => {
                waking = null;
                // Le bail a couru : ce que l'autre appareil a laissé se retente, même inchangé.
                attempted.clear();
                workspaceChanged();
            }, wait)
        };
    }

    function viewOf(instanceId: number | null, workspaceId: number): Promise<MemberKeyView> {
        const id = `${instanceId}:${workspaceId}`;
        let task = views.get(id);
        if (!task) {
            const conn = deps.connectionFor(instanceId);
            if (!conn) return Promise.reject(new Error('Cette instance est déconnectée.'));
            const reading = conn.send('memberKeys.mine', {}, { workspaceId });
            task = reading;
            views.set(id, reading);
            reading.catch(() => {
                if (views.get(id) === reading) views.delete(id);
            });
        }
        return task;
    }

    function openedKeys(
        ring: Keyring,
        userId: number,
        workspaceId: number,
        entry: MemberKeyView['features'][number]
    ): Promise<ReadonlyMap<number, AesKey>> {
        let mine = opened.get(ring);
        if (!mine) opened.set(ring, (mine = new Map()));
        const id = `${workspaceId}:${entry.feature}:${entry.copies.map((c) => `${c.kid}=${c.sealed}`).join(',')}`;
        let task = mine.get(id);
        if (!task) {
            const opening = deps
                .provider()
                .then((provider) => openFeatureKeys(provider, ring, userId, workspaceId, entry));
            task = opening;
            mine.set(id, opening);
            const kept = mine;
            opening.catch(() => kept.delete(id));
        }
        return task;
    }

    /** Le chiffre d'une fonctionnalité scellée sur ce que le compte en ouvre, relu ; `null` quand il n'en tient pas la clé courante. */
    async function freshCells(
        instanceId: number | null,
        ring: Keyring,
        workspaceId: number,
        feature: string
    ): Promise<CellCipher | null> {
        views.delete(`${instanceId}:${workspaceId}`);
        const view = await viewOf(instanceId, workspaceId);
        const entry = view.features.find((f) => f.feature === feature);
        if (!entry) return null;
        const keys = await openedKeys(ring, view.userId, workspaceId, entry);
        if (!keys.has(entry.current)) return null;
        const escrow = await deps.agent.workspaceKeyring(workspaceId);
        return cellCipher(await deps.provider(), feature, {
            // En retour sous la clé de l'espace, celle des membres ne fait plus que relire.
            current: entry.unsealing ? escrow.current : entry.current,
            keys: new Map([...escrow.keys, ...keys])
        });
    }

    const admitOn =
        (instanceId: number | null, ring: Keyring): AdmitKeys =>
        (members) =>
            deps.admit(instanceId, ring, members);

    /**
     * Renouvelle la clé d'une fonctionnalité si elle est due, et passe sous la
     * clé courante ce qui n'y est pas. Vrai quand l'onglet a de quoi relire.
     */
    function pass(instanceId: number | null, ring: Keyring, due: Omit<DueRenewal, 'renewing'>): Promise<boolean> {
        const id = `${instanceId}:${due.workspaceId}:${due.feature}`;
        const running = passes.get(id);
        if (running) return running;
        const conn = deps.connectionFor(instanceId);
        const left = leftover(due.stale, due.renewalDue);
        // Les clés que le serveur garde pour l'espace ne se lisent que sur l'instance affichée.
        if (!conn || instanceId !== deps.activeInstance() || attempted.get(id) === left) return Promise.resolve(false);
        attempted.set(id, left);
        const task = (async (): Promise<boolean> => {
            const provider = await deps.provider();
            const work = (): Promise<RenewalOutcome> =>
                renewSealedFeature(
                    provider,
                    conn,
                    ring,
                    due,
                    () => freshCells(instanceId, ring, due.workspaceId, due.feature),
                    admitOn(instanceId, ring)
                );
            const outcome = deps.exclusive ? await deps.exclusive(`renew:${id}`, work) : await work();
            if (outcome === null) {
                attempted.delete(id);
                return false;
            }
            if (outcome.busyUntil !== null) {
                attempted.delete(id);
                lookAgainAt(outcome.busyUntil);
                return false;
            }
            if (!outcome.done && outcome.stale !== null) attempted.set(id, leftover(outcome.stale, null));
            return outcome.changed;
        })()
            .catch(() => {
                // Une passe coupée par autre chose qu'un refus reprend à la prochaine occasion.
                attempted.delete(id);
                return false;
            })
            .then((changed) => {
                passes.delete(id);
                if (changed) {
                    views.delete(`${instanceId}:${due.workspaceId}`);
                    emit();
                    deps.changed?.(due.feature);
                }
                return changed;
            });
        passes.set(id, task);
        return task;
    }

    /**
     * Le chiffre d'une fonctionnalité scellée de bout en bout dans cet espace ;
     * `null` quand elle ne l'est pas. `ask` : l'invite du mot de passe peut
     * s'ouvrir, et ce qui attend d'être rescellé l'est avant de répondre.
     */
    async function sealedLook(
        feature: string,
        workspaceId: number,
        ask: boolean,
        again = true,
        prompted = false
    ): Promise<KeyLook | null> {
        if (!deps.sealable(feature)) return null;
        const instanceId = deps.activeInstance();
        const view = await viewOf(instanceId, workspaceId);
        const entry = view.features.find((f) => f.feature === feature);
        if (!entry) return null;

        const slot = `${instanceId}:${workspaceId}:${feature}`;
        const seen = seenKids.get(slot);
        seenKids.set(slot, entry.current);
        // Renouvelée ailleurs : ce qu'une vue ouverte a lu avec l'ancienne clé est à relire.
        if (seen !== undefined && seen !== entry.current) deps.changed?.(feature);

        if (!entry.copies.some((copy) => copy.kid === entry.current)) {
            if (entry.holders.length === 0) return blocked('lost');
            if (view.identity) {
                return { status: { state: 'waiting', since: entry.since, holders: entry.holders }, cipher: null };
            }
            if (!deps.passwordEncryption()) return blocked('passwordEncryption');
            // Le déverrouillage tire la paire de clés qui manque : après lui, le compte attend comme les autres.
            if (ask && again && !deps.agent.held(instanceId)) {
                await deps.agent.keyring();
                views.delete(`${instanceId}:${workspaceId}`);
                return sealedLook(feature, workspaceId, false, false);
            }
            return LOCKED;
        }

        const held = deps.agent.held(instanceId)?.ring ?? null;
        if (ask && !held && !prompted) {
            await deps.agent.keyring();
            // L'invite a pu rester ouverte longtemps : la clé lue avant elle a pu être renouvelée entre-temps.
            views.delete(`${instanceId}:${workspaceId}`);
            return sealedLook(feature, workspaceId, ask, again, true);
        }
        let ring = ask ? await deps.agent.keyring() : held;
        if (!ring) return LOCKED;
        if (await deps.recoveryLags(instanceId, ring)) {
            if (!ask) return LOCKED;
            ring = await deps.coverRecovery(instanceId, ring);
        }
        if (!ring.identity) return blocked('lost');
        let keys: ReadonlyMap<number, AesKey>;
        try {
            keys = await openedKeys(ring, view.userId, workspaceId, entry);
        } catch (e) {
            if (e instanceof CryptoFailure && e.reason === 'unsupported') return blocked('unsupported');
            throw e;
        }
        if (!keys.has(entry.current)) return blocked('lost');

        const escrow = await deps.agent.workspaceKeyring(workspaceId);
        const cellKeys: CellKeys = {
            current: entry.unsealing ? escrow.current : entry.current,
            keys: new Map([...escrow.keys, ...keys])
        };
        const cells = cellCipher(await deps.provider(), feature, cellKeys);
        const retiring = entry.copies.some((copy) => copy.state === 'retiring');
        if (entry.canRenew && (entry.stale > 0 || entry.renewalDue !== null || retiring)) {
            if (entry.renewing && !passes.has(slot)) {
                lookAgainAt(entry.renewing.until);
            } else {
                const turn = pass(instanceId, ring, {
                    workspaceId,
                    feature,
                    stale: entry.stale,
                    renewalDue: entry.renewalDue
                });
                // Un module ne lit que des cellules qu'il sait ouvrir, et scelle sous la clé qui vaut : la passe d'abord.
                if (ask && again && (await turn)) return sealedLook(feature, workspaceId, ask, false);
            }
        }
        // Ce qui se scelle pendant le retour l'est déjà sous la clé que le serveur garde.
        const protection = entry.unsealing || entry.escrowed > 0 ? 'escrowed' : 'endToEnd';
        return ready(cells, protection, entry.unsealing || entry.stale > 0, escrow.lost);
    }

    const sharedWorkspace = (scope: CipherScope): number | null => {
        const workspace = deps.activeWorkspace();
        return scope === 'workspace' && workspace?.kind === 'shared' ? workspace.id : null;
    };

    async function escrowed(feature: string, workspaceId: number): Promise<KeyLook> {
        const escrow = await deps.agent.workspaceKeyring(workspaceId);
        return ready(cellCipher(await deps.provider(), feature, escrow), 'escrowed', false, escrow.lost);
    }

    async function look(feature: string, scope: CipherScope): Promise<KeyLook> {
        const shared = sharedWorkspace(scope);
        if (shared !== null) return (await sealedLook(feature, shared, false)) ?? escrowed(feature, shared);
        const ring = await deps.agent.peek();
        if (!ring || (await deps.recoveryLags(deps.activeInstance(), ring))) return LOCKED;
        return accountLook(await deps.provider(), feature, ring, known.get(ring));
    }

    /** Ce que l'onglet doit aux espaces du compte : les clés qu'on attend de lui, et celles qu'il lui revient de renouveler. */
    function hand(instanceId: number | null, ring: Keyring): void {
        if (!ring.identity) return;
        handing = handing
            .then(async () => {
                const conn = deps.connectionFor(instanceId);
                if (!conn) return;
                const { granted, renewals } = await distributeMemberKeys(
                    await deps.provider(),
                    conn,
                    ring,
                    admitOn(instanceId, ring)
                );
                if (granted > 0) {
                    views.clear();
                    emit();
                    deps.changed?.(null);
                }
                for (const due of renewals) {
                    if (due.renewing && !passes.has(`${instanceId}:${due.workspaceId}:${due.feature}`)) {
                        lookAgainAt(due.renewing.until);
                    } else await pass(instanceId, ring, due);
                }
            })
            // Ce qui échoue attend la prochaine occasion : un détenteur qui déverrouille, un espace qui change.
            .catch(() => {});
    }

    function workspaceChanged(): void {
        views.clear();
        // Une clé abandonnée ou retirée change ce que l'espace annonce des siennes.
        deps.agent.rereadWorkspaces();
        emit();
        const instanceId = deps.activeInstance();
        const ring = deps.agent.held(instanceId)?.ring;
        if (ring) hand(instanceId, ring);
    }

    return {
        async cipher(feature, scope) {
            const shared = sharedWorkspace(scope);
            if (shared !== null) {
                const found = (await sealedLook(feature, shared, true)) ?? (await escrowed(feature, shared));
                if (found.cipher) return found.cipher;
                const { status } = found;
                if (status.state === 'waiting' || status.state === 'blocked') {
                    throw new ClientKeyUnavailableError(status);
                }
                throw new Error('Les clés de ce navigateur n’ont pas pu être ouvertes.');
            }
            const instanceId = deps.activeInstance();
            let ring = await deps.agent.keyring();
            if (await deps.recoveryLags(instanceId, ring)) ring = await deps.coverRecovery(instanceId, ring);
            const outcome = await settle(instanceId, ring);
            const { cipher } = accountLook(await deps.provider(), feature, ring, outcome);
            if (!cipher) throw new Error('Les clés de ce navigateur n’ont pas pu être ouvertes.');
            return cipher;
        },
        peek: async (feature, scope) => (await look(feature, scope)).cipher,
        look,
        async accountOn(instanceId, feature, unlock) {
            let ring = await deps.agent.peek(instanceId);
            if (!ring) {
                await unlock();
                ring = deps.agent.held(instanceId)?.ring ?? null;
            }
            if (!ring) throw new Error('Les clés de cette instance n’ont pas pu être ouvertes.');
            // La fenêtre du code neuf ne s'ouvre que sur l'instance affichée.
            if (await deps.recoveryLags(instanceId, ring)) {
                throw new RecoveryCodePendingError(
                    'Votre compte là-bas doit d’abord noter son nouveau code de récupération : ouvrez cette instance, puis recommencez.'
                );
            }
            return build(cellCipher(await deps.provider(), feature, ring), 'escrowed', NONE_LOST);
        },
        warm() {
            const instanceId = deps.activeInstance();
            const ring = deps.agent.held(instanceId)?.ring;
            if (ring) void settle(instanceId, ring);
        },
        adopted(instanceId, ring) {
            // Une session qui vient de se déverrouiller peut ce qu'elle ne pouvait pas l'instant d'avant.
            attempted.clear();
            hand(instanceId, ring);
        },
        workspaceChanged,
        async reread() {
            views.clear();
            attempted.clear();
            deps.agent.rereadWorkspaces();
            await deps.agent.refresh(deps.activeInstance()).catch(() => {});
            emit();
        },
        subscribe(fn) {
            listeners.add(fn);
            return () => listeners.delete(fn);
        }
    };
}

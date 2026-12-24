import { FeatureError, type SdkLogger } from '@deveye/types/sdk/server';
import type { UserColor } from '@deveye/types';

import {
    ELEMENT_MAX_CHARS,
    SCENE_MAX_BYTES,
    SCENE_MAX_ELEMENTS,
    SERVER_ORIGIN,
    STALE_BOARD_KEY,
    WHITEBOARD_APPEARANCE_EVENT,
    WHITEBOARD_CLOSED_EVENT,
    WHITEBOARD_ELEMENTS_EVENT,
    WHITEBOARD_FILE_EVENT,
    WHITEBOARD_PEERS_EVENT,
    WHITEBOARD_PRESENCE_EVENT,
    WHITEBOARD_REKEYED_EVENT,
    WHITEBOARD_SAVED_EVENT,
    type BoardAppearance,
    type SceneElement,
    type WhiteboardPeer,
    type WhiteboardPresence
} from '../../contracts/domain';
import { assertFits, ordered, pruneTombstones, sizeOf, wins } from './merge';

/** Ce que la séance demande au stockage, sans rien savoir du chiffrement. */
export interface StoredScene {
    workspaceId: number;
    version: number;
    /** Un tableau scellé : ses éléments sont des enveloppes, et il n'en reçoit pas d'autres. */
    sealed: boolean;
    /** Le rang de la clé sous laquelle ces enveloppes sont scellées ; `null` pour un tableau ordinaire. */
    kid: number | null;
    elements: SceneElement[];
}

export type SaveResult = { ok: true; version: number } | { ok: false; reason: 'gone' | 'moved' | 'stale' | 'tooLarge' };

/** Où en est la clé d'un tableau scellé : le rang sous lequel elle a été tirée, et si elle est à tirer de nouveau. */
export interface BoardKeyState {
    kid: number;
    stale: boolean;
}

/** Ce qu'un renouvellement pose avec la scène : la cellule de la clé neuve, et ce qu'elle scelle hors des éléments. */
export interface BoardRekey {
    key: string;
    kid: number;
    title: string;
    preview: string | null;
}

export interface SceneStore {
    load(boardId: number): Promise<StoredScene | null>;
    /** Compare-and-set sur `baseVersion`. */
    save(input: {
        boardId: number;
        workspaceId: number;
        baseVersion: number;
        elements: readonly SceneElement[];
        userId: number | null;
    }): Promise<SaveResult>;
    /** La scène sous une clé neuve, avec cette clé, le titre et l'aperçu, d'une seule écriture. Compare-and-set sur `baseVersion`. */
    rekey(input: {
        boardId: number;
        workspaceId: number;
        baseVersion: number;
        elements: readonly SceneElement[];
        userId: number;
        seal: BoardRekey;
    }): Promise<SaveResult>;
    ownerOverQuota(workspaceId: number): Promise<boolean>;
}

export interface SessionsDeps {
    store: SceneStore;
    publishTo(workspaceId: number, userIds: readonly number[], event: string, payload: unknown): void;
    /** La grille des membres se relit : date et aperçu ont bougé. */
    changed(workspaceId: number): void;
    /**
     * Ce compte peut-il encore suivre ce tableau depuis cet espace : toujours
     * membre, un rôle qui le lit, et un tableau qui y est toujours visible.
     */
    mayFollow(boardId: number, workspaceId: number, userId: number): Promise<boolean>;
    logger: SdkLogger;
    now?(): number;
}

/** Un pair muet ce temps est parti : un onglet tué n'envoie pas de `leave`. */
const PEER_TTL_MS = 20_000;
/** Écriture après ce silence... */
const SAVE_IDLE_MS = 2_000;
/** ... et au moins à cette cadence tant que les traits continuent. */
const SAVE_MAX_DIRTY_MS = 15_000;
/** Une séance vide et écrite reste ce temps en mémoire : rouvrir le tableau ne relit rien. */
const EVICT_AFTER_MS = 5 * 60_000;
const QUOTA_RECHECK_MS = 10 * 60_000;
/** Un pair qui ne fait qu'écouter perd sa place au plus ce temps après avoir perdu le droit de suivre. */
const FOLLOW_RECHECK_MS = 5_000;
/** La grille d'un membre relit au plus une fois par minute pendant qu'on dessine. */
const CHANGED_FLOOR_MS = 60_000;
/** Le tour d'un navigateur qui renouvelle la clé d'un tableau, prolongé à chaque image : au-delà, un autre le reprend. */
export const REKEY_LEASE_MS = 60_000;
/** Une séance ouverte apprend au plus ce temps après que la clé de l'étage a changé : celle du tableau ne scelle plus rien. */
export const KEY_RECHECK_MS = 5_000;
export const MAX_PEERS = 32;
export const MAX_SESSIONS = 200;

/** L'enveloppe neuve dit-elle en clair ce que disait celle qu'elle remplace ? Le pseudonyme d'une image change avec la clé. */
function sameEnvelope(next: SceneElement, current: SceneElement | undefined): boolean {
    return (
        current !== undefined &&
        next.version === current.version &&
        next.versionNonce === current.versionNonce &&
        next.isDeleted === current.isDeleted &&
        (next.index ?? null) === (current.index ?? null) &&
        next.updated === current.updated &&
        (next.fileId == null) === (current.fileId == null)
    );
}

interface Peer extends WhiteboardPeer {
    /** La salle de la connexion : un tableau projeté se suit depuis un autre espace. */
    workspaceId: number;
    seenAt: number;
    /** La dernière fois que son droit de suivre a été relu. */
    checkedAt: number;
}

interface Session {
    boardId: number;
    home: number;
    sealed: boolean;
    /** La clé d'un tableau scellé, telle qu'elle a été relue en dernier, et quand. */
    key: BoardKeyState | null;
    keyCheckedAt: number;
    /** Le siège qui renouvelle la clé, et jusqu'à quand son tour tient. */
    rekey: { clientId: string; until: number } | null;
    elements: Map<string, SceneElement>;
    sizes: Map<string, number>;
    bytes: number;
    version: number;
    seq: number;
    edits: number;
    dirtySince: number | null;
    lastEditAt: number;
    lastUserId: number | null;
    /** Le plafond atteint à la dernière écriture : on ne réessaie qu'après une modification. */
    tooLargeAtEdit: number | null;
    peers: Map<string, Peer>;
    overQuota: boolean;
    quotaCheckedAt: number;
    saving: Promise<void> | null;
    emptySince: number | null;
    changedAt: number;
}

export interface JoinInput {
    boardId: number;
    home: number;
    clientId: string;
    connId: string | null;
    userId: number;
    workspaceId: number;
    name: string;
    color: UserColor;
    canWrite: boolean;
    /** `null` pour un tableau ordinaire. */
    key: BoardKeyState | null;
}

export interface PushResult {
    seq: number;
    accepted: number;
    refused: 'quota' | 'tooLarge' | null;
}

/**
 * Les séances des tableaux ouverts, en mémoire de ce processus. Le serveur fait
 * autorité : il fusionne les éléments reçus, numérote ce qu'il rediffuse, et
 * écrit la scène en base sans attendre personne.
 */
export class Sessions {
    private readonly sessions = new Map<number, Session>();
    private readonly loading = new Map<number, Promise<Session>>();
    private readonly now: () => number;

    constructor(private readonly deps: SessionsDeps) {
        this.now = deps.now ?? Date.now;
    }

    participants(boardId: number): number {
        return this.sessions.get(boardId)?.peers.size ?? 0;
    }

    /** La séance ouverte de ce tableau est-elle celle d'un tableau scellé ? Faux sans séance. */
    sealed(boardId: number): boolean {
        return this.sessions.get(boardId)?.sealed ?? false;
    }

    /** Ce compte est-il assis à la séance ouverte de ce tableau ? Avec `clientId` : sous ce siège-là. */
    seats(boardId: number, userId: number, clientId?: string): boolean {
        const peers = this.sessions.get(boardId)?.peers;
        if (!peers) return false;
        if (clientId !== undefined) return peers.get(clientId)?.userId === userId;
        for (const peer of peers.values()) if (peer.userId === userId) return true;
        return false;
    }

    /**
     * `kid` : le rang de la clé sous laquelle la scène rendue est scellée. Un
     * autre que celui de `input.key` : la ligne que l'appelant a lue date d'avant
     * un renouvellement, il la relit.
     */
    async join(input: JoinInput): Promise<{
        seq: number;
        elements: SceneElement[];
        peers: WhiteboardPeer[];
        overQuota: boolean;
        kid: number | null;
    }> {
        let session = await this.open(input.boardId);
        if (session.home !== input.home) {
            // Déplacé entre la lecture de la ligne et l'ouverture : la séance repart de la base.
            await this.close(input.boardId, 'moved');
            session = await this.open(input.boardId);
        }
        if (!session.peers.has(input.clientId) && session.peers.size >= MAX_PEERS) {
            throw new FeatureError('conflict', 'Ce tableau a déjà trop de participants : réessayez plus tard.');
        }
        if (input.key !== null && session.key !== null && input.key.kid !== session.key.kid) {
            // La ligne lue par l'appelant et la scène tenue ici ne sont pas sous la même clé : la base tranche.
            await session.saving;
            await this.absorbStored(session);
        }
        const at = this.now();
        session.peers.set(input.clientId, {
            clientId: input.clientId,
            connId: input.connId,
            userId: input.userId,
            workspaceId: input.workspaceId,
            name: input.name,
            color: input.color,
            canWrite: input.canWrite,
            seenAt: at,
            checkedAt: at
        });
        session.emptySince = null;
        if (input.key !== null && input.key.kid === session.key?.kid) {
            session.key = input.key;
            session.keyCheckedAt = at;
        }
        if (at - session.quotaCheckedAt > QUOTA_RECHECK_MS) await this.checkQuota(session);
        this.publishPeers(session);
        return {
            seq: session.seq,
            elements: ordered(session.elements.values()),
            peers: this.peersOf(session),
            overQuota: session.overQuota,
            kid: session.key?.kid ?? null
        };
    }

    async leave(boardId: number, clientId: string, userId: number): Promise<void> {
        const session = this.sessions.get(boardId);
        const peer = session?.peers.get(clientId);
        if (!session || !peer || peer.userId !== userId) return;
        session.peers.delete(clientId);
        this.publishPeers(session);
        if (session.peers.size === 0) {
            session.emptySince = this.now();
            await this.flush(session);
        }
    }

    /**
     * `kid` : le rang sous lequel ce navigateur tient la clé d'un tableau
     * scellé. Une clé à renouveler, en cours de renouvellement, ou qui n'est
     * plus celle du tableau ne scelle plus rien ici.
     */
    push(
        boardId: number,
        clientId: string,
        userId: number,
        incoming: readonly SceneElement[],
        kid?: number
    ): PushResult {
        const { session, peer } = this.seat(boardId, clientId, userId);
        peer.seenAt = this.now();
        assertFits(incoming, session.sealed);
        const key = session.key;
        if (session.sealed && (key === null || key.stale || this.turn(session) !== null || kid !== key.kid)) {
            throw new FeatureError('conflict', 'La clé de ce tableau a changé : il se recharge.', STALE_BOARD_KEY);
        }

        let delta = 0;
        let added = 0;
        const winners: { el: SceneElement; size: number }[] = [];
        for (const el of incoming) {
            const size = sizeOf(el);
            if (size > ELEMENT_MAX_CHARS) {
                throw new FeatureError('validation', 'Un élément du dessin est trop volumineux pour être enregistré.');
            }
            const current = session.elements.get(el.id);
            if (!wins(el, current)) continue;
            delta += size - (session.sizes.get(el.id) ?? 0);
            if (current === undefined) added++;
            winners.push({ el, size });
        }

        let refused: PushResult['refused'] = null;
        if (delta > 0 && session.overQuota) refused = 'quota';
        else if (session.bytes + delta > SCENE_MAX_BYTES || session.elements.size + added > SCENE_MAX_ELEMENTS) {
            refused = 'tooLarge';
        }
        // Une poussée qui agrandit est écartée en entier : la moitié d'un geste
        // (un trait sans son groupe) serait pire que rien.
        if (refused !== null || winners.length === 0) return { seq: session.seq, accepted: 0, refused };

        for (const { el, size } of winners) {
            session.elements.set(el.id, el);
            session.sizes.set(el.id, size);
        }
        session.bytes += delta;
        session.seq += 1;
        session.edits += 1;
        session.lastEditAt = this.now();
        session.dirtySince ??= session.lastEditAt;
        session.lastUserId = userId;
        this.broadcast(session, WHITEBOARD_ELEMENTS_EVENT, {
            boardId,
            seq: session.seq,
            from: clientId,
            elements: winners.map((w) => w.el)
        });
        return { seq: session.seq, accepted: winners.length, refused: null };
    }

    /** Ce que le serveur vient de relire de la clé du tableau, pour la séance ouverte. */
    keyed(boardId: number, key: BoardKeyState): void {
        const session = this.sessions.get(boardId);
        if (!session) return;
        session.key = key;
        session.keyCheckedAt = this.now();
    }

    /**
     * Le rang de la clé d'un tableau scellé quand il est temps de la confronter
     * à celle de l'étage, `null` sinon. La relecture est prise : les poussées
     * qui suivent ne la refont pas.
     */
    keyDue(boardId: number): number | null {
        const session = this.sessions.get(boardId);
        const at = this.now();
        if (!session || session.key === null || at - session.keyCheckedAt < KEY_RECHECK_MS) return null;
        session.keyCheckedAt = at;
        return session.key.kid;
    }

    /** La clé de l'étage vient d'être relue : celle du tableau, si c'est toujours elle, est-elle dépassée ? */
    keyChecked(boardId: number, kid: number, stale: boolean): void {
        const session = this.sessions.get(boardId);
        if (session?.key?.kid === kid) session.key = { kid, stale };
    }

    /**
     * Ce siège prend le tour de renouveler la clé, et reçoit la scène à
     * resceller, écrite d'abord : rien n'y entre plus d'ici qu'il la pose.
     * `busy` : un autre siège tient le tour, jusqu'à cette heure au plus.
     */
    async rekeyBegin(
        boardId: number,
        clientId: string,
        userId: number
    ): Promise<{ busy: number } | { elements: SceneElement[] }> {
        const { session, peer } = this.seat(boardId, clientId, userId);
        peer.seenAt = this.now();
        if (!peer.canWrite) throw new FeatureError('forbidden', 'Ce tableau vous est ouvert en lecture seule.');
        const held = this.turn(session);
        if (held !== null && held.clientId !== clientId) return { busy: held.until };
        session.rekey = { clientId, until: this.now() + REKEY_LEASE_MS };
        await session.saving;
        await this.flush(session);
        await session.saving;
        return { elements: ordered(session.elements.values()) };
    }

    /** Le tour de ce siège tient-il encore ? Prolongé si oui, levé sinon. */
    rekeyTouch(boardId: number, clientId: string, userId: number): void {
        const { session, peer } = this.seat(boardId, clientId, userId);
        peer.seenAt = this.now();
        if (this.turn(session)?.clientId !== clientId) {
            throw new FeatureError('conflict', 'Le renouvellement de la clé a expiré : il reprend.');
        }
        session.rekey = { clientId, until: this.now() + REKEY_LEASE_MS };
    }

    /**
     * Pose la scène rescellée à la place de celle que `rekeyBegin` a rendue :
     * les mêmes éléments, un pour un, dans leur enveloppe neuve. Écrite avec sa
     * clé avant que la séance la tienne, puis annoncée aux participants.
     */
    async rekey(
        boardId: number,
        clientId: string,
        userId: number,
        incoming: readonly SceneElement[],
        seal: BoardRekey
    ): Promise<void> {
        this.rekeyTouch(boardId, clientId, userId);
        const { session } = this.seat(boardId, clientId, userId);
        assertFits(incoming, true);
        const next = new Map(incoming.map((el) => [el.id, el]));
        const same =
            next.size === incoming.length &&
            next.size === session.elements.size &&
            incoming.every((el) => sameEnvelope(el, session.elements.get(el.id)));
        if (!same) {
            throw new FeatureError('conflict', 'Le tableau a changé pendant le renouvellement de sa clé : il reprend.');
        }
        await session.saving;
        const result = await this.deps.store.rekey({
            boardId,
            workspaceId: session.home,
            baseVersion: session.version,
            elements: ordered(next.values()),
            userId,
            seal
        });
        if (!result.ok) {
            session.rekey = null;
            // Un autre serveur a écrit entre-temps : le prochain tour repart de ce que la base tient.
            if (result.reason === 'stale') await this.absorbStored(session);
            throw new FeatureError(
                result.reason === 'tooLarge' ? 'validation' : 'conflict',
                result.reason === 'tooLarge'
                    ? 'Ce dessin est trop volumineux : 8 Mo au plus, images à part.'
                    : 'Le tableau a changé pendant le renouvellement de sa clé : il reprend.'
            );
        }
        session.elements = next;
        session.sizes = new Map();
        session.bytes = 0;
        for (const el of next.values()) {
            const size = sizeOf(el);
            session.sizes.set(el.id, size);
            session.bytes += size;
        }
        session.version = result.version;
        session.dirtySince = null;
        session.lastUserId = userId;
        session.seq += 1;
        session.key = { kid: seal.kid, stale: false };
        session.keyCheckedAt = this.now();
        session.rekey = null;
        this.broadcast(session, WHITEBOARD_REKEYED_EVENT, { boardId, by: clientId });
        session.changedAt = this.now();
        this.deps.changed(session.home);
    }

    /** Ce pair suit-il le tableau depuis un autre espace que le sien : un partage peut lui être retiré. */
    foreign(boardId: number, clientId: string): boolean {
        const session = this.sessions.get(boardId);
        const peer = session?.peers.get(clientId);
        return session !== undefined && peer !== undefined && peer.workspaceId !== session.home;
    }

    /**
     * Relit maintenant le droit de ce pair. `false` : il ne l'a plus, sa place
     * est fermée et son écran prévenu.
     */
    async recheck(boardId: number, clientId: string): Promise<boolean> {
        const session = this.sessions.get(boardId);
        const peer = session?.peers.get(clientId);
        return !session || !peer || this.verify(session, clientId, peer);
    }

    presence(boardId: number, clientId: string, userId: number, presence: WhiteboardPresence): void {
        const { session, peer } = this.seat(boardId, clientId, userId);
        peer.seenAt = this.now();
        if (session.peers.size < 2) return;
        this.broadcast(session, WHITEBOARD_PRESENCE_EVENT, { boardId, clientId, ...presence });
    }

    /** Une image vient d'arriver : les autres participants la demandent. */
    notifyFile(boardId: number, fileId: string): void {
        const session = this.sessions.get(boardId);
        if (session) this.broadcast(session, WHITEBOARD_FILE_EVENT, { boardId, fileId });
    }

    /** Le fond ou le thème a changé : tous les participants l'appliquent, l'auteur compris. */
    notifyAppearance(boardId: number, appearance: BoardAppearance): void {
        const session = this.sessions.get(boardId);
        if (session) this.broadcast(session, WHITEBOARD_APPEARANCE_EVENT, { boardId, ...appearance });
    }

    /** Avant une copie : la base porte tout ce que la séance tient. */
    async flushNow(boardId: number): Promise<void> {
        const session = this.sessions.get(boardId);
        if (!session) return;
        await session.saving;
        await this.flush(session);
        await session.saving;
    }

    /**
     * Ferme la séance, écrite d'abord sauf `discard` (une suppression), et
     * prévient les participants, dont l'écran se referme.
     */
    async close(boardId: number, reason: 'removed' | 'moved', opts: { discard?: boolean } = {}): Promise<void> {
        const session = this.sessions.get(boardId);
        if (!session) return;
        if (!opts.discard) await this.flushNow(boardId);
        this.sessions.delete(boardId);
        if (session.peers.size > 0) this.broadcast(session, WHITEBOARD_CLOSED_EVENT, { boardId, reason });
    }

    async tick(): Promise<void> {
        const at = this.now();
        for (const session of [...this.sessions.values()]) {
            let left = false;
            for (const [clientId, peer] of session.peers) {
                if (at - peer.seenAt > PEER_TTL_MS) {
                    session.peers.delete(clientId);
                    left = true;
                }
            }
            if (left) {
                this.publishPeers(session);
                if (session.peers.size === 0) session.emptySince = at;
            }
            for (const [clientId, peer] of [...session.peers]) {
                if (at - peer.checkedAt > FOLLOW_RECHECK_MS) await this.verify(session, clientId, peer);
            }
            if (session.peers.size > 0 && at - session.quotaCheckedAt > QUOTA_RECHECK_MS) {
                await this.checkQuota(session);
            }
            const due =
                session.dirtySince !== null &&
                session.saving === null &&
                session.tooLargeAtEdit !== session.edits &&
                (at - session.lastEditAt >= SAVE_IDLE_MS || at - session.dirtySince >= SAVE_MAX_DIRTY_MS);
            if (due) await this.flush(session);
            if (
                session.peers.size === 0 &&
                session.dirtySince === null &&
                session.saving === null &&
                session.emptySince !== null &&
                at - session.emptySince > EVICT_AFTER_MS
            ) {
                this.sessions.delete(session.boardId);
            }
        }
    }

    /** À l'arrêt du serveur : tout ce qui n'est pas écrit l'est. */
    async stop(): Promise<void> {
        for (const session of this.sessions.values()) {
            await session.saving;
            await this.flush(session);
            await session.saving;
        }
        this.sessions.clear();
    }

    // ── Interne ────────────────────────────────────────────────────────────

    private seat(boardId: number, clientId: string, userId: number): { session: Session; peer: Peer } {
        const session = this.sessions.get(boardId);
        const peer = session?.peers.get(clientId);
        if (!session || !peer || peer.userId !== userId) {
            throw new FeatureError('conflict', 'Séance expirée : le tableau se recharge.');
        }
        return { session, peer };
    }

    /** Le tour de renouvellement en cours, tant qu'il tient et que son siège est là. */
    private turn(session: Session): { clientId: string; until: number } | null {
        const held = session.rekey;
        if (held === null || this.now() >= held.until || !session.peers.has(held.clientId)) return null;
        return held;
    }

    private async open(boardId: number): Promise<Session> {
        const live = this.sessions.get(boardId);
        if (live) return live;
        const pending = this.loading.get(boardId);
        if (pending) return pending;
        if (this.sessions.size >= MAX_SESSIONS) {
            throw new FeatureError(
                'conflict',
                'Trop de tableaux sont ouverts sur ce serveur : réessayez dans un instant.'
            );
        }
        const load = (async () => {
            const stored = await this.deps.store.load(boardId);
            if (stored === null) throw new FeatureError('not_found', 'Ce tableau n’existe plus.');
            const session: Session = {
                boardId,
                home: stored.workspaceId,
                sealed: stored.sealed,
                key: stored.kid === null ? null : { kid: stored.kid, stale: false },
                keyCheckedAt: 0,
                rekey: null,
                elements: new Map(),
                sizes: new Map(),
                bytes: 0,
                version: stored.version,
                seq: 0,
                edits: 0,
                dirtySince: null,
                lastEditAt: 0,
                lastUserId: null,
                tooLargeAtEdit: null,
                peers: new Map(),
                overQuota: false,
                quotaCheckedAt: 0,
                saving: null,
                emptySince: null,
                changedAt: 0
            };
            for (const el of stored.elements) {
                const size = sizeOf(el);
                session.elements.set(el.id, el);
                session.sizes.set(el.id, size);
                session.bytes += size;
            }
            this.sessions.set(boardId, session);
            return session;
        })();
        this.loading.set(boardId, load);
        try {
            return await load;
        } finally {
            this.loading.delete(boardId);
        }
    }

    private flush(session: Session): Promise<void> {
        if (session.saving) return session.saving;
        if (session.dirtySince === null) return Promise.resolve();
        session.bytes -= pruneTombstones(session.elements, session.sizes, this.now());
        const editsAtSnapshot = session.edits;
        const snapshot = ordered(session.elements.values());
        session.saving = this.deps.store
            .save({
                boardId: session.boardId,
                workspaceId: session.home,
                baseVersion: session.version,
                elements: snapshot,
                userId: session.lastUserId
            })
            .then(async (result) => {
                if (result.ok) {
                    session.version = result.version;
                    session.tooLargeAtEdit = null;
                    if (session.edits === editsAtSnapshot) session.dirtySince = null;
                    this.broadcast(session, WHITEBOARD_SAVED_EVENT, {
                        boardId: session.boardId,
                        at: Math.floor(this.now() / 1000),
                        failure: null
                    });
                    if (this.now() - session.changedAt >= CHANGED_FLOOR_MS || session.peers.size === 0) {
                        session.changedAt = this.now();
                        this.deps.changed(session.home);
                    }
                    return;
                }
                if (result.reason === 'stale') {
                    await this.absorbStored(session);
                    return;
                }
                if (result.reason === 'tooLarge') {
                    session.tooLargeAtEdit = editsAtSnapshot;
                    this.broadcast(session, WHITEBOARD_SAVED_EVENT, {
                        boardId: session.boardId,
                        at: Math.floor(this.now() / 1000),
                        failure: 'tooLarge'
                    });
                    return;
                }
                this.sessions.delete(session.boardId);
                if (session.peers.size > 0) {
                    this.broadcast(session, WHITEBOARD_CLOSED_EVENT, {
                        boardId: session.boardId,
                        reason: result.reason === 'moved' ? 'moved' : 'removed'
                    });
                }
            })
            .catch((error: unknown) => {
                this.deps.logger.error({ err: error, boardId: session.boardId }, 'whiteboard: scène non écrite');
                this.broadcast(session, WHITEBOARD_SAVED_EVENT, {
                    boardId: session.boardId,
                    at: Math.floor(this.now() / 1000),
                    failure: 'error'
                });
            })
            .finally(() => {
                session.saving = null;
            });
        return session.saving;
    }

    /**
     * Quelqu'un a écrit la scène hors de cette séance (un autre serveur sur la
     * même base) : sa version se fusionne à la nôtre, et ce qu'elle apporte part
     * aux participants comme une poussée. L'écriture suivante repart de là.
     * Rescellée sous une autre clé, elle remplace la nôtre : nos enveloppes ne
     * s'ouvrent plus, et les récrire les rendrait illisibles pour de bon.
     */
    private async absorbStored(session: Session): Promise<void> {
        const stored = await this.deps.store.load(session.boardId);
        if (stored === null || stored.workspaceId !== session.home) return;
        session.version = stored.version;
        if (session.key !== null && stored.kid !== null && stored.kid !== session.key.kid) {
            session.elements = new Map();
            session.sizes = new Map();
            session.bytes = 0;
            for (const el of stored.elements) {
                const size = sizeOf(el);
                session.elements.set(el.id, el);
                session.sizes.set(el.id, size);
                session.bytes += size;
            }
            session.key = { kid: stored.kid, stale: false };
            session.keyCheckedAt = 0;
            session.rekey = null;
            session.dirtySince = null;
            session.tooLargeAtEdit = null;
            session.seq += 1;
            // Chaque participant reprend sa place : ce qu'il avait dessiné de plus repart sous la clé neuve.
            this.broadcast(session, WHITEBOARD_REKEYED_EVENT, { boardId: session.boardId, by: SERVER_ORIGIN });
            return;
        }
        const winners: SceneElement[] = [];
        for (const el of stored.elements) {
            if (!wins(el, session.elements.get(el.id))) continue;
            const size = sizeOf(el);
            session.bytes += size - (session.sizes.get(el.id) ?? 0);
            session.elements.set(el.id, el);
            session.sizes.set(el.id, size);
            winners.push(el);
        }
        if (winners.length === 0) return;
        session.seq += 1;
        this.broadcast(session, WHITEBOARD_ELEMENTS_EVENT, {
            boardId: session.boardId,
            seq: session.seq,
            from: SERVER_ORIGIN,
            elements: winners
        });
    }

    private async checkQuota(session: Session): Promise<void> {
        session.quotaCheckedAt = this.now();
        try {
            session.overQuota = await this.deps.store.ownerOverQuota(session.home);
        } catch (error) {
            // Une panne de la facturation ne bloque jamais un dessin.
            this.deps.logger.error({ err: error, boardId: session.boardId }, 'whiteboard: offre illisible');
            session.overQuota = false;
        }
    }

    /** Ferme la place d'un pair qui n'a plus le droit de suivre. Une panne de la lecture ne ferme rien. */
    private async verify(session: Session, clientId: string, peer: Peer): Promise<boolean> {
        peer.checkedAt = this.now();
        let allowed: boolean;
        try {
            allowed = await this.deps.mayFollow(session.boardId, peer.workspaceId, peer.userId);
        } catch (error) {
            this.deps.logger.error({ err: error, boardId: session.boardId }, 'whiteboard: droit de suivre illisible');
            return true;
        }
        if (allowed) return true;
        if (session.peers.delete(clientId)) {
            this.deps.publishTo(peer.workspaceId, [peer.userId], WHITEBOARD_CLOSED_EVENT, {
                boardId: session.boardId,
                reason: 'revoked'
            });
            this.publishPeers(session);
            if (session.peers.size === 0) session.emptySince = this.now();
        }
        return false;
    }

    private peersOf(session: Session): WhiteboardPeer[] {
        return [...session.peers.values()].map(({ clientId, connId, userId, name, color, canWrite }) => ({
            clientId,
            connId,
            userId,
            name,
            color,
            canWrite
        }));
    }

    private publishPeers(session: Session): void {
        this.broadcast(session, WHITEBOARD_PEERS_EVENT, { boardId: session.boardId, peers: this.peersOf(session) });
    }

    /** Une trame par salle des participants, à leurs seuls comptes. */
    private broadcast(session: Session, event: string, payload: unknown): void {
        const rooms = new Map<number, Set<number>>();
        for (const peer of session.peers.values()) {
            const users = rooms.get(peer.workspaceId) ?? new Set<number>();
            users.add(peer.userId);
            rooms.set(peer.workspaceId, users);
        }
        for (const [workspaceId, users] of rooms) this.deps.publishTo(workspaceId, [...users], event, payload);
    }
}

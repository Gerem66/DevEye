import type { ClientCipher } from '@deveye/types/sdk/client';
import {
    errorNote,
    invalidate,
    onLiveCursors,
    onServerEvent,
    onSocketOpen,
    openItemKey,
    randomUuid,
    withSecrecy,
    type ErrorNoteInput,
    type LiveCursorCodec
} from 'deveye-sdk-client';
import { useEffect, useMemo, useSyncExternalStore } from 'react';

import {
    appearanceFrameSchema,
    BOARD_KEY_CELL,
    closedFrameSchema,
    elementsFrameSchema,
    ELEMENT_MAX_CHARS,
    fileFrameSchema,
    isStaleBoardKey,
    peersFrameSchema,
    presenceFrameSchema,
    PUSH_MAX_ELEMENTS,
    rekeyedFrameSchema,
    savedFrameSchema,
    SEALED_ELEMENT_TYPE,
    WHITEBOARD_APPEARANCE_EVENT,
    WHITEBOARD_CLOSED_EVENT,
    WHITEBOARD_ELEMENTS_EVENT,
    WHITEBOARD_FILE_EVENT,
    WHITEBOARD_PEERS_EVENT,
    WHITEBOARD_PRESENCE_EVENT,
    WHITEBOARD_REKEYED_EVENT,
    WHITEBOARD_SAVED_EVENT,
    type BoardAppearance,
    type BoardFile,
    type SceneElement,
    type WhiteboardFileMime,
    type WhiteboardPeer,
    type WhiteboardPresence
} from '../contracts/domain';
import { sealedBoardCodec, type SealedBoardCodec } from '../contracts/sealedBoard';
import { api } from './api';
import { renewFromSeat } from './rekey';
import { aliasId } from './sealed';
import { DeltaTracker, isBlankText } from './sync/delta';
import { gate } from './sync/seqGate';
import { throttle } from './sync/throttle';

/** Ce que la séance demande à l'éditeur, sans rien importer d'Excalidraw. */
export interface SceneBridge {
    /** Tous les éléments, supprimés compris. */
    elements(): readonly SceneElement[];
    /** Fusionne des éléments venus d'ailleurs, hors de l'historique d'annulation. */
    merge(remote: readonly SceneElement[]): void;
    peers(peers: readonly RemotePeer[]): void;
    file(id: string): { mimeType: string; dataURL: string } | null;
    addFiles(files: readonly BoardFile[]): void;
}

export interface RemotePeer extends WhiteboardPeer, WhiteboardPresence {
    /** Sa dernière position dans la scène, celle de son curseur DevEye. */
    pointer: { x: number; y: number } | null;
}

/**
 * `locked`, `unreadable` et `renewing` ne valent que pour un tableau scellé :
 * la session s'est verrouillée (le siège est rendu, la clé du tableau lâchée),
 * les clés de ce navigateur n'ouvrent pas celle du tableau, ou sa clé est à
 * renouveler et ce qui se dessine attend la neuve.
 */
export type SessionStatus =
    | 'joining'
    | 'synced'
    | 'sending'
    | 'offline'
    | 'quota'
    | 'tooLarge'
    | 'saveFailed'
    | 'locked'
    | 'unreadable'
    | 'renewing';

export interface SessionView {
    status: SessionStatus;
    /** La scène de la première entrée : l'éditeur s'ouvre dessus. */
    initial: { elements: SceneElement[] } | null;
    /** Le titre lu à l'entrée, ou donné ici depuis : celui d'un tableau scellé n'existe en clair que là. */
    title: string;
    /** Le tableau est chiffré de bout en bout. Connu à la première entrée. */
    sealed: boolean;
    /** Les éléments reçus que la clé du tableau n'a pas ouverts : ils ne sont pas dessinés. */
    unreadable: number;
    canWrite: boolean;
    appearance: BoardAppearance;
    /** Le canal des curseurs, une fois la séance rejointe sur cette socket. */
    channel: string | null;
    /** Sur un tableau scellé, ce qui scelle les curseurs de ce canal sous la clé du tableau. */
    cursorCodec: LiveCursorCodec | null;
    /** Les autres participants. */
    peers: readonly WhiteboardPeer[];
    closed: 'removed' | 'moved' | 'revoked' | null;
    error: ErrorNoteInput | null;
}

const PRESENCE_MS = 100;
const PUSH_MS = 100;
/** Bien sous les 20 s au bout desquelles le serveur oublie un participant muet. */
const HEARTBEAT_MS = 8_000;
const REJOIN_FLOOR_MS = 2_000;
/** Temps sans envoi avant d'afficher « Enregistré » : l'état ne clignote pas au fil d'un geste. */
const QUIET_MS = 1_000;
/** Un renouvellement manqué reprend après ce délai, doublé à chaque échec, une minute au plus. */
const RENEW_RETRY_MS = 3_000;
const RENEW_RETRY_MAX_MS = 60_000;

/**
 * La clé d'un tableau, ouverte par les clés de l'onglet, et celles qui l'ont
 * ouverte. Les clés qu'il tenait peuvent dater : d'un autre mode du compte, ou
 * d'avant qu'un autre membre renouvelle celle de l'espace. Relues, elles ont
 * le dernier mot.
 */
async function openBoardKey(
    tier: ClientCipher,
    cell: string
): Promise<{ codec: SealedBoardCodec; tier: ClientCipher }> {
    try {
        return { codec: sealedBoardCodec(await openItemKey(tier, BOARD_KEY_CELL, cell), aliasId), tier };
    } catch (e) {
        const held = await api.peekClientCipher({ reread: true });
        if (held === null) throw e;
        return { codec: sealedBoardCodec(await openItemKey(held, BOARD_KEY_CELL, cell), aliasId), tier: held };
    }
}

/**
 * Un tableau ouvert, côté navigateur : l'entrée dans la séance, l'envoi de ce
 * qui change ici, l'application de ce qui change ailleurs, et la reprise après
 * une trame perdue ou une coupure. Le serveur fait autorité.
 */
export class BoardSession {
    readonly clientId = randomUuid();
    private view: SessionView = {
        status: 'joining',
        initial: null,
        title: '',
        sealed: false,
        unreadable: 0,
        canWrite: false,
        appearance: { background: null, theme: null },
        channel: null,
        cursorCodec: null,
        peers: [],
        closed: null,
        error: null
    };
    private readonly listeners = new Set<() => void>();
    private readonly tracker = new DeltaTracker();
    private bridge: SceneBridge | null = null;
    private pendingRemote: SceneElement[] = [];
    private lastSeq = 0;
    private serverFiles = new Set<string>();
    private readonly fetching = new Set<string>();
    private readonly uploading = new Set<string>();
    private readonly unsent = new Set<string>();
    private readonly remote = new Map<string, WhiteboardPeer & WhiteboardPresence>();
    /** Les positions reçues du canal, par connexion. */
    private readonly positions = new Map<string, { x: number; y: number }>();
    private stopCursors: (() => void) | null = null;
    private pushing = false;
    private joining: Promise<void> | null = null;
    private lastJoinAt = 0;
    private collaboratorsFrame: number | null = null;
    private settleTimer: ReturnType<typeof setTimeout> | null = null;
    private presence: WhiteboardPresence = { selectedIds: [], laser: false };
    /** Le chiffre d'un tableau scellé, tant que la session est déverrouillée. */
    private codec: SealedBoardCodec | null = null;
    /** La cellule dont `codec` vient : la même à l'entrée suivante, il resert sans rien redemander. */
    private keyCell: string | null = null;
    /** Le rang sous lequel la clé du tableau a été tirée : ce qui part scellé le porte. */
    private kid: number | undefined = undefined;
    /** La clé du tableau est à renouveler : il se lit, et rien ne s'y écrit avant la neuve. */
    private stale = false;
    private renewTimer: ReturnType<typeof setTimeout> | null = null;
    private renewFailures = 0;
    /** Le codec des curseurs, refait seulement quand la connexion ou la clé change : un neuf redéclare la surface. */
    private live: { connId: string; board: SealedBoardCodec; codec: LiveCursorCodec } | null = null;
    private readonly unopened = new Set<string>();
    /** Ce qui arrive s'ouvre dans l'ordre où le serveur l'a envoyé. */
    private inbox: Promise<void> = Promise.resolve();
    /** Entrer peut demander le mot de passe : à l'ouverture et sur le geste de déverrouiller, jamais de soi-même. */
    private mayPrompt = true;
    /** Les aperçus en cours d'envoi : celui de la fermeture part avant que le siège soit rendu. */
    private readonly previews = new Set<Promise<boolean>>();
    private readonly pushes = throttle(() => void this.pump(), PUSH_MS);
    private readonly presences = throttle(() => this.sendPresence(), PRESENCE_MS);
    private stops: (() => void)[] = [];

    constructor(readonly boardId: number) {}

    readonly subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    };

    readonly snapshot = (): SessionView => this.view;

    start(): void {
        if (this.stops.length > 0) return;
        const mine =
            <T extends { boardId: number }>(cb: (frame: T) => void) =>
            (frame: T) => {
                if (frame.boardId === this.boardId) cb(frame);
            };
        const heartbeat = setInterval(() => this.sendPresence(), HEARTBEAT_MS);
        const onBeforeUnload = (e: BeforeUnloadEvent) => {
            if (this.pending()) e.preventDefault();
        };
        const onVisible = () => {
            if (document.visibilityState === 'visible') void this.join();
        };
        window.addEventListener('beforeunload', onBeforeUnload);
        document.addEventListener('visibilitychange', onVisible);
        this.stops = [
            onServerEvent(
                WHITEBOARD_ELEMENTS_EVENT,
                elementsFrameSchema,
                mine((f) => this.onElements(f))
            ),
            onServerEvent(
                WHITEBOARD_PRESENCE_EVENT,
                presenceFrameSchema,
                mine((f) => this.onPresence(f))
            ),
            onServerEvent(
                WHITEBOARD_PEERS_EVENT,
                peersFrameSchema,
                mine((f) => this.onPeers(f.peers))
            ),
            onServerEvent(
                WHITEBOARD_SAVED_EVENT,
                savedFrameSchema,
                mine((f) => this.onSaved(f.failure))
            ),
            onServerEvent(
                WHITEBOARD_FILE_EVENT,
                fileFrameSchema,
                mine((f) => this.onFile(f.fileId))
            ),
            onServerEvent(
                WHITEBOARD_APPEARANCE_EVENT,
                appearanceFrameSchema,
                mine((f) => this.set({ appearance: { background: f.background, theme: f.theme } }))
            ),
            onServerEvent(
                WHITEBOARD_CLOSED_EVENT,
                closedFrameSchema,
                mine((f) => this.set({ closed: f.reason }))
            ),
            onServerEvent(
                WHITEBOARD_REKEYED_EVENT,
                rekeyedFrameSchema,
                mine((f) => {
                    if (f.by !== this.clientId) void this.rejoin();
                })
            ),
            onSocketOpen(() => {
                // Le laissez-passer du canal tenait à l'ancienne socket : la surface attend la nouvelle entrée.
                this.set({ channel: null });
                void this.join();
            }),
            () => clearInterval(heartbeat),
            () => window.removeEventListener('beforeunload', onBeforeUnload),
            () => document.removeEventListener('visibilitychange', onVisible)
        ];
    }

    /** Ce qui restait à envoyer part, puis la séance est quittée. */
    stop(): void {
        for (const stop of this.stops) stop();
        this.stops = [];
        this.stopCursors?.();
        this.stopCursors = null;
        this.presences.cancel();
        this.pushes.cancel();
        if (this.collaboratorsFrame !== null) cancelAnimationFrame(this.collaboratorsFrame);
        if (this.settleTimer !== null) clearTimeout(this.settleTimer);
        this.cancelRenewal();
        // Ce qui a été dessiné pendant que la clé se renouvelait part sous la neuve.
        const renewed = this.stale && this.joining !== null ? this.joining : Promise.resolve();
        void renewed
            .then(() => this.pump())
            .then(() => Promise.allSettled([...this.previews]))
            .finally(() => {
                this.codec = null;
                this.leave();
            });
    }

    /**
     * La session s'est verrouillée sur un tableau scellé : sa clé est lâchée et
     * le siège rendu. L'éditeur reste monté, et ce qui s'y dessine attend.
     */
    lock(): void {
        if (!this.view.sealed || this.view.status === 'locked' || this.view.status === 'unreadable') return;
        this.codec = null;
        this.pushes.cancel();
        this.cancelRenewal();
        this.leave();
        this.set({ status: 'locked', channel: null });
    }

    /**
     * Les clés de l'onglet ont changé : celle de l'espace vient d'être
     * renouvelée par un membre. La séance reprend sa place, et tire une clé
     * neuve au tableau si elle peut y écrire.
     */
    keysChanged(): void {
        if (!this.view.sealed) return;
        if (this.view.status === 'unreadable') this.set({ status: 'joining' });
        void this.rejoin();
    }

    /** Le geste de déverrouiller : la séance est reprise, et ce qui attendait part. */
    unlock(): Promise<void> {
        if (this.view.status !== 'locked') return Promise.resolve();
        this.mayPrompt = true;
        this.lastJoinAt = 0;
        return this.join();
    }

    /** Scellé sous la clé du tableau s'il est scellé. */
    async rename(title: string): Promise<void> {
        await this.written(async (codec, kid) => {
            const sealedTitle = codec === null ? undefined : await codec.sealTitle(title);
            await withSecrecy(() =>
                api.send(
                    'whiteboard.rename',
                    sealedTitle === undefined
                        ? { boardId: this.boardId, title }
                        : { boardId: this.boardId, title: '', sealedTitle, kid }
                )
            );
        });
        this.set({ title });
    }

    /**
     * Envoie l'aperçu que `making` rend, scellé si le tableau l'est. `false` :
     * il n'y avait rien à envoyer. La promesse est reçue telle quelle pour que
     * l'aperçu pris au démontage de l'éditeur soit connu avant `stop()`.
     */
    savePreview(making: Promise<string | null>): Promise<boolean> {
        const sending = (async () => {
            const dataURL = await making;
            if (dataURL === null) return false;
            await this.written(async (codec, kid) =>
                api.send(
                    'whiteboard.setPreview',
                    codec === null
                        ? { boardId: this.boardId, dataURL }
                        : { boardId: this.boardId, sealed: await codec.sealPreview(dataURL), kid }
                )
            );
            return true;
        })();
        this.previews.add(sending);
        const done = (): boolean => this.previews.delete(sending);
        sending.then(done, done);
        return sending;
    }

    /** Le titre scellé que la liste rend a changé : renommé depuis un autre onglet. */
    async retitle(sealedTitle: string): Promise<void> {
        const title = await this.codec?.openTitle(sealedTitle);
        if (typeof title === 'string' && title !== this.view.title) this.set({ title });
    }

    /** L'éditeur est prêt (ou démonté) : ce qui est arrivé entre-temps s'y applique. */
    bind(bridge: SceneBridge | null): void {
        this.bridge = bridge;
        if (bridge === null) return;
        if (this.pendingRemote.length > 0) {
            bridge.merge(this.pendingRemote);
            this.pendingRemote = [];
        }
        this.publishPeers();
        // Excalidraw rend son API avant d'avoir chargé la scène de départ : ses images se demandent d'après elle.
        this.requestFiles([...(this.view.initial?.elements ?? []), ...bridge.elements()]);
    }

    /** La scène a changé ici. */
    changed(): void {
        if (this.view.canWrite) this.pushes.schedule();
    }

    selection(ids: string[]): void {
        if (ids.join() === this.presence.selectedIds.join()) return;
        this.presence = { ...this.presence, selectedIds: ids };
        this.presences.schedule();
    }

    laser(on: boolean): void {
        if (on === this.presence.laser) return;
        this.presence = { ...this.presence, laser: on };
        this.presences.schedule();
    }

    /** Le fond ou le thème change ici : appliqué tout de suite, défait sur refus. */
    setAppearance(patch: Partial<BoardAppearance>): void {
        if (!this.view.canWrite) return;
        const before = this.view.appearance;
        this.set({ appearance: { ...before, ...patch } });
        api.send('whiteboard.setAppearance', { boardId: this.boardId, ...patch })
            .then(() => invalidate('whiteboard.list'))
            .catch((e: unknown) =>
                this.set({
                    appearance: before,
                    error: errorNote(e, 'L’apparence du tableau n’a pas pu être enregistrée.')
                })
            );
    }

    /** Quelque chose attend de partir : quitter la page le perdrait. */
    pending(): boolean {
        if (this.pushing) return true;
        if (this.bridge === null || !this.view.canWrite) return false;
        return this.outgoing(this.bridge, 1).length > 0;
    }

    /** Ce que la scène a de plus récent que le serveur, `max` éléments au plus. */
    private outgoing(bridge: SceneBridge, max: number): SceneElement[] {
        return this.tracker.diff(
            bridge.elements().filter((el) => !isBlankText(el)),
            max
        );
    }

    /** Le chiffre du tableau s'il est scellé, `null` s'il est ordinaire. Lève quand la session est verrouillée. */
    private sealing(): SealedBoardCodec | null {
        if (this.view.sealed && this.codec === null) throw new Error('Session verrouillée.');
        return this.codec;
    }

    /** Un tableau scellé sans sa clé : rien ne part, rien ne s'ouvre. */
    private paused(): boolean {
        return this.view.sealed && this.codec === null;
    }

    /** Rien ne s'écrit : la clé manque, ou elle est à renouveler. Lire continue dans le second cas. */
    private held(): boolean {
        return this.paused() || this.stale;
    }

    /**
     * Ce qui s'écrit scellé hors de la scène, le titre et l'aperçu : après le
     * renouvellement en cours, et une seconde fois sous la clé neuve quand le
     * serveur répond que celle du tableau vient de changer.
     */
    private async written<T>(run: (codec: SealedBoardCodec | null, kid: number | undefined) => Promise<T>): Promise<T> {
        if (this.stale) await this.joining;
        try {
            return await run(this.sealing(), this.kid);
        } catch (e) {
            if (!isStaleBoardKey(e)) throw e;
            await this.rejoin();
            return run(this.sealing(), this.kid);
        }
    }

    /** Reprend sa place sans attendre, après l'entrée en cours : elle a pu lire le tableau juste avant qu'il change. */
    private rejoin(): Promise<void> {
        return (this.joining ?? Promise.resolve()).then(() => {
            this.lastJoinAt = 0;
            return this.join();
        });
    }

    private cancelRenewal(): void {
        if (this.renewTimer !== null) clearTimeout(this.renewTimer);
        this.renewTimer = null;
    }

    private renewLater(ms: number): void {
        this.cancelRenewal();
        this.renewTimer = setTimeout(() => {
            this.renewTimer = null;
            void this.rejoin();
        }, ms);
    }

    /**
     * La clé du tableau est à renouveler, et ce siège peut y écrire : il lui en
     * tire une neuve, ou attend le navigateur qui s'en occupe déjà.
     */
    private async renew(tier: ClientCipher): Promise<void> {
        let outcome;
        try {
            outcome = await renewFromSeat(this.boardId, this.clientId, tier);
        } catch (e) {
            // Tour repris, dessin changé entre-temps, clé de l'espace renouvelée de nouveau : la séance reprend.
            this.renewFailures += 1;
            this.renewLater(Math.min(RENEW_RETRY_MS * 2 ** (this.renewFailures - 1), RENEW_RETRY_MAX_MS));
            if (this.renewFailures > 1) {
                this.set({ error: errorNote(e, 'La clé de ce tableau n’a pas pu être renouvelée : nouvel essai.') });
            }
            return;
        }
        if (this.view.status === 'locked') return;
        if (outcome.state === 'busy') {
            // L'annonce de la clé neuve arrive d'ordinaire avant : ceci couvre un navigateur parti en chemin.
            this.renewLater(Math.min(Math.max(outcome.until - Date.now(), RENEW_RETRY_MS), RENEW_RETRY_MAX_MS));
            return;
        }
        if (outcome.state === 'done') {
            this.codec = outcome.codec;
            this.keyCell = outcome.key;
        }
        this.renewFailures = 0;
        if ((await this.enter(false)) !== null) this.renewLater(RENEW_RETRY_MS);
    }

    private leave(): void {
        api.send('whiteboard.leave', { boardId: this.boardId, clientId: this.clientId }).catch(() => undefined);
    }

    private enqueue(task: () => Promise<void>): Promise<void> {
        this.inbox = this.inbox.then(task, task);
        return this.inbox;
    }

    /** Ce qui arrive, tel que l'éditeur le dessine : ouvert par la clé d'un tableau scellé. */
    private async opened(elements: readonly SceneElement[]): Promise<SceneElement[]> {
        const codec = this.codec;
        if (codec === null) return [...elements];
        const clear = await Promise.all(elements.map((el) => codec.openElement(el)));
        const out: SceneElement[] = [];
        clear.forEach((el, i) => {
            const id = elements[i]?.id;
            if (el !== null) {
                this.unopened.delete(el.id);
                out.push(el);
            } else if (typeof id === 'string') this.unopened.add(id);
        });
        if (this.unopened.size !== this.view.unreadable) this.set({ unreadable: this.unopened.size });
        return out;
    }

    /** Ce qui part, tel que le serveur le range : scellé par la clé d'un tableau scellé. */
    private async wired(elements: readonly SceneElement[]): Promise<SceneElement[]> {
        const codec = this.codec;
        const out = codec === null ? [...elements] : await Promise.all(elements.map((el) => codec.sealElement(el)));
        return out.filter((el) => JSON.stringify(el).length < ELEMENT_MAX_CHARS);
    }

    // ── Interne ────────────────────────────────────────────────────────────

    private set(patch: Partial<SessionView>): void {
        this.view = { ...this.view, ...patch };
        for (const listener of this.listeners) listener();
    }

    private join(): Promise<void> {
        if (this.joining) return this.joining;
        if (this.view.closed !== null || this.view.status === 'unreadable') return Promise.resolve();
        // Verrouillée, la séance attend le geste de déverrouiller : une socket rouverte ne demande pas le mot de passe.
        if (this.view.status === 'locked' && !this.mayPrompt) return Promise.resolve();
        const wait = Math.max(0, this.lastJoinAt + REJOIN_FLOOR_MS - Date.now());
        this.joining = (async () => {
            if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
            this.lastJoinAt = Date.now();
            const prompt = this.mayPrompt;
            this.mayPrompt = false;
            try {
                const tier = await this.enter(prompt);
                if (tier !== null) await this.renew(tier);
            } catch (e) {
                const code = (e as { code?: string }).code;
                if (code === 'not_found' || code === 'forbidden') this.set({ closed: this.view.closed ?? 'removed' });
                else if (code === 'locked') {
                    // Seul un tableau scellé répond ainsi : la session est verrouillée, ou l'invite a été refermée.
                    this.codec = null;
                    this.set({ status: 'locked', sealed: true, channel: null, error: null });
                } else this.set({ status: 'offline', error: errorNote(e, 'Le tableau n’a pas pu être ouvert.') });
            } finally {
                this.joining = null;
            }
        })();
        return this.joining;
    }

    /** Rend les clés de l'onglet quand celle du tableau est à renouveler par ce siège, `null` sinon. */
    private async enter(prompt: boolean): Promise<ClientCipher | null> {
        const seat = () =>
            api.send('whiteboard.join', { boardId: this.boardId, clientId: this.clientId }, { timeoutMs: 30_000 });
        let tier: ClientCipher | null = null;
        const res = await seat().catch(async (e: unknown) => {
            if ((e as { code?: string }).code !== 'locked' || !prompt) throw e;
            // Le mot de passe rend ses clés à l'onglet et rouvre la session : une seule invite pour les deux.
            tier = await api.clientCipher();
            return withSecrecy(seat);
        });
        this.lastSeq = res.seq;
        this.serverFiles = new Set(res.fileIds);
        this.tracker.reset(res.elements);

        let title = res.title;
        const renewing = res.sealed !== null && res.sealed.stale && res.canWrite;
        if (res.sealed !== null) {
            try {
                const unopened = this.codec === null || this.keyCell !== res.sealed.key;
                if (unopened || renewing) {
                    tier ??= prompt ? await api.clientCipher() : await api.peekClientCipher();
                    if (tier === null) throw Object.assign(new Error('locked'), { code: 'locked' });
                }
                if (unopened && tier !== null) {
                    const opened = await openBoardKey(tier, res.sealed.key);
                    this.codec = opened.codec;
                    this.keyCell = res.sealed.key;
                    tier = opened.tier;
                }
            } catch (e) {
                this.codec = null;
                this.leave();
                if ((e as { code?: string }).code === 'locked') throw e;
                this.set({ status: 'unreadable', sealed: true, channel: null, error: null });
                return null;
            }
            title = (await this.codec?.openTitle(res.sealed.title)) ?? '';
        }
        this.kid = res.sealed?.kid;
        this.stale = res.sealed?.stale ?? false;

        const mine = res.peers.find((peer) => peer.clientId === this.clientId)?.connId ?? null;
        const cursorCodec = res.sealed === null ? null : this.cursorCodecFor(mine);
        // Un tableau scellé qui n'a pas de quoi sceller ses curseurs n'en montre pas.
        const channel = res.sealed !== null && cursorCodec === null ? null : res.channel;

        await this.enqueue(async () => {
            this.unopened.clear();
            const elements = await this.opened(res.elements);
            if (this.bridge) this.bridge.merge(elements);
            else if (this.view.initial !== null) this.pendingRemote = elements;
            this.onPeers(res.peers);
            this.watchCursors(channel);
            this.set({
                status: renewing ? 'renewing' : res.overQuota ? 'quota' : 'synced',
                initial: this.view.initial ?? { elements },
                title,
                sealed: res.sealed !== null,
                unreadable: this.unopened.size,
                canWrite: res.canWrite,
                appearance: res.appearance,
                channel,
                cursorCodec,
                error: null
            });
            // Ce qui a été dessiné hors ligne, ou session verrouillée, part maintenant.
            if (this.bridge) {
                this.requestFiles(this.bridge.elements());
                this.pushes.schedule();
            }
        });
        return renewing ? tier : null;
    }

    private cursorCodecFor(connId: string | null): LiveCursorCodec | null {
        const board = this.codec;
        if (board === null || connId === null) return null;
        if (this.live?.connId !== connId || this.live.board !== board) {
            this.live = {
                connId,
                board,
                codec: {
                    seal: (plain) => board.sealLive(plain, connId),
                    open: (sealed, from) => board.openLive(sealed, from)
                }
            };
        }
        return this.live.codec;
    }

    private onElements(frame: { seq: number; from: string; elements: SceneElement[] }): void {
        const verdict = gate(this.lastSeq, frame.seq);
        if (verdict === 'stale') return;
        if (verdict === 'gap') {
            void this.join();
            return;
        }
        this.lastSeq = frame.seq;
        if (frame.from === this.clientId) return;
        if (this.paused()) return;
        // Une enveloppe arrivée avant la clé du tableau ne se dessine pas : la séance la relira en entrant.
        if (this.codec === null && frame.elements.some((el) => el.type === SEALED_ELEMENT_TYPE)) {
            void this.join();
            return;
        }
        this.tracker.received(frame.elements);
        void this.enqueue(async () => {
            const elements = await this.opened(frame.elements);
            if (this.bridge) {
                this.bridge.merge(elements);
                this.requestFiles(elements);
            } else this.pendingRemote.push(...elements);
        });
    }

    private onPresence(frame: { clientId: string } & WhiteboardPresence): void {
        const known = this.remote.get(frame.clientId);
        if (!known) return;
        this.remote.set(frame.clientId, { ...known, selectedIds: frame.selectedIds, laser: frame.laser });
        this.publishPeers();
    }

    /** Les positions du canal ne passent à l'éditeur que pendant un laser : il n'en dessine que la traînée. */
    private watchCursors(channel: string | null): void {
        this.stopCursors?.();
        this.stopCursors =
            channel === null
                ? null
                : onLiveCursors(channel, (cursors) => {
                      this.positions.clear();
                      for (const { connId, cursor } of cursors)
                          this.positions.set(connId, { x: cursor.x, y: cursor.y });
                      if ([...this.remote.values()].some((peer) => peer.laser)) this.publishPeers();
                  });
    }

    private onPeers(peers: readonly WhiteboardPeer[]): void {
        const others = peers.filter((p) => p.clientId !== this.clientId);
        const next = new Map<string, WhiteboardPeer & WhiteboardPresence>();
        for (const peer of others) {
            const known = this.remote.get(peer.clientId);
            next.set(peer.clientId, {
                ...peer,
                selectedIds: known?.selectedIds ?? [],
                laser: known?.laser ?? false
            });
        }
        this.remote.clear();
        for (const [id, peer] of next) this.remote.set(id, peer);
        this.set({ peers: others });
        this.publishPeers();
    }

    private onSaved(failure: 'tooLarge' | 'error' | null): void {
        if (failure === 'tooLarge') this.set({ status: 'tooLarge' });
        else if (failure === 'error') this.set({ status: 'saveFailed' });
        else if (this.view.status === 'tooLarge' || this.view.status === 'saveFailed') {
            this.set({ status: this.pending() ? 'sending' : 'synced' });
        }
    }

    private onFile(fileId: string): void {
        this.serverFiles.add(fileId);
        if (this.bridge) this.requestFiles(this.bridge.elements());
    }

    /** Une image par trame d'animation au plus : les pointeurs arrivent par dizaines. */
    private publishPeers(): void {
        if (this.collaboratorsFrame !== null || this.bridge === null) return;
        this.collaboratorsFrame = requestAnimationFrame(() => {
            this.collaboratorsFrame = null;
            this.bridge?.peers(
                [...this.remote.values()].map((peer) => ({
                    ...peer,
                    pointer: peer.connId === null ? null : (this.positions.get(peer.connId) ?? null)
                }))
            );
        });
    }

    private sendPresence(): void {
        if (this.view.initial === null || this.view.closed !== null || this.paused()) return;
        api.post('whiteboard.presence', {
            boardId: this.boardId,
            clientId: this.clientId,
            selectedIds: this.presence.selectedIds.slice(0, PUSH_MAX_ELEMENTS),
            laser: this.presence.laser
        });
    }

    private async pump(): Promise<void> {
        const bridge = this.bridge;
        if (this.pushing || bridge === null || !this.view.canWrite || this.view.closed !== null) return;
        if (this.held()) return;
        this.pushing = true;
        // Le rang se lit avec la clé qui scelle : une clé renouvelée pendant l'envoi le fait refuser, et il repart.
        const kid = this.kid;
        let batch: SceneElement[] = [];
        try {
            batch = await this.wired(this.outgoing(bridge, PUSH_MAX_ELEMENTS));
        } catch {
            // Rien n'est parti : le prochain trait recalcule.
        }
        if (batch.length === 0) {
            this.pushing = false;
            await this.uploadFiles();
            return;
        }
        this.tracker.sending(batch);
        if (this.view.status === 'synced') this.set({ status: 'sending' });
        try {
            const res = await api.send(
                'whiteboard.push',
                { boardId: this.boardId, clientId: this.clientId, elements: batch, kid },
                { timeoutMs: 30_000 }
            );
            this.tracker.sent(batch);
            if (res.refused !== null) this.set({ status: res.refused });
            else {
                if (this.view.status === 'offline') this.set({ status: 'sending' });
                if (this.view.status === 'sending') this.settleLater();
            }
        } catch (e) {
            this.tracker.failed(batch);
            if ((e as { code?: string }).code === 'conflict') void this.join();
            else this.set({ status: 'offline' });
        } finally {
            this.pushing = false;
        }
        if (this.outgoing(bridge, 1).length > 0) this.pushes.schedule();
        await this.uploadFiles();
    }

    private settleLater(): void {
        if (this.settleTimer !== null) clearTimeout(this.settleTimer);
        this.settleTimer = setTimeout(() => {
            this.settleTimer = null;
            if (this.view.status === 'sending' && !this.pending()) this.set({ status: 'synced' });
        }, QUIET_MS);
    }

    /** Les images de la scène que le serveur n'a pas encore, une à la fois. */
    private async uploadFiles(): Promise<void> {
        const bridge = this.bridge;
        if (bridge === null || !this.view.canWrite || this.held()) return;
        const codec = this.codec;
        const kid = this.kid;
        for (const fileId of fileIdsOf(bridge.elements())) {
            const stored = codec === null ? fileId : codec.aliasOf(fileId);
            if (this.serverFiles.has(stored) || this.uploading.has(fileId) || this.unsent.has(fileId)) continue;
            const file = bridge.file(fileId);
            if (file === null) continue;
            this.uploading.add(fileId);
            try {
                const sealed = codec === null ? null : await codec.sealFile({ id: fileId, ...file });
                if (codec !== null && sealed === null) throw new Error('Image illisible.');
                await api.send(
                    'whiteboard.fileAdd',
                    sealed === null
                        ? {
                              boardId: this.boardId,
                              fileId,
                              mimeType: file.mimeType as WhiteboardFileMime,
                              dataURL: file.dataURL
                          }
                        : { boardId: this.boardId, fileId: sealed.fileId, sealed: sealed.sealed, kid },
                    { timeoutMs: 120_000 }
                );
                this.serverFiles.add(stored);
            } catch (e) {
                if (isStaleBoardKey(e)) {
                    // La clé du tableau vient de changer : l'image repartira sous la neuve.
                    void this.join();
                    return;
                }
                // Refusée (offre pleine, format) : elle reste ici sans repartir à chaque trait.
                this.unsent.add(fileId);
                this.set({ error: errorNote(e, 'Une image n’a pas pu être enregistrée.') });
            } finally {
                this.uploading.delete(fileId);
            }
        }
    }

    /** Les images montrées que l'éditeur n'a pas, demandées par lots. */
    private requestFiles(elements: readonly SceneElement[]): void {
        const bridge = this.bridge;
        const codec = this.codec;
        if (bridge === null || this.paused()) return;
        const storedAs = (id: string): string => (codec === null ? id : codec.aliasOf(id));
        const wanted = fileIdsOf(elements).filter(
            (id) => this.serverFiles.has(storedAs(id)) && !this.fetching.has(id) && bridge.file(id) === null
        );
        if (wanted.length === 0) return;
        for (const id of wanted) this.fetching.add(id);
        void (async () => {
            let ask = wanted.map(storedAs);
            try {
                while (ask.length > 0) {
                    const res = await api.send(
                        'whiteboard.files',
                        { boardId: this.boardId, fileIds: ask },
                        { timeoutMs: 60_000 }
                    );
                    const files =
                        codec === null
                            ? res.files
                            : (await Promise.all(res.sealed.map((file) => codec.openFile(file)))).filter(
                                  (file) => file !== null
                              );
                    if (files.length > 0) this.bridge?.addFiles(files);
                    ask = res.more;
                }
            } catch {
                // Une image absente reste un cadre vide : rien d'autre ne casse.
            } finally {
                for (const id of wanted) this.fetching.delete(id);
            }
        })();
    }
}

function fileIdsOf(elements: readonly SceneElement[]): string[] {
    const ids = new Set<string>();
    for (const el of elements) {
        if (!el.isDeleted && el.type === 'image' && typeof el.fileId === 'string') ids.add(el.fileId);
    }
    return [...ids];
}

/** La séance d'un tableau, le temps que l'éditeur est monté. */
export function useBoardSession(boardId: number): [SessionView, BoardSession] {
    const session = useMemo(() => new BoardSession(boardId), [boardId]);
    const view = useSyncExternalStore(session.subscribe, session.snapshot, session.snapshot);
    useEffect(() => {
        session.start();
        return () => session.stop();
    }, [session]);
    return [view, session];
}

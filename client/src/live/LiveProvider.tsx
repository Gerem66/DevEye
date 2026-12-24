import { LIVE_CURSOR_COMMAND, liveCursorSchema, type LiveCursor } from '@deveye/types';
import { createContext, useContext, useEffect, useMemo, useRef, type ReactNode } from 'react';

import { ws } from '@/api/ws';
import { refreshLive, resetLiveCursors } from '@/stores/live';
import { closeCursorChat, openCursorChat, rememberPointer, setSayCodec } from './cursorChat';
import { cursorKindAt } from './cursorKind';
import {
    aloneOn,
    popupSurface,
    surfaceInForce,
    useCursorsOff,
    useDeclaredSurface,
    type CursorSurface
} from './cursorSurface';
import { useHideLiveCursors } from './hideCursors';
import { sealCursor, sealedPoster } from './sealedFrames';
import { useActiveWorkspace, useWorkspaceState } from '@/stores/workspace';

/**
 * Le cycle de vie de la présence, et la surface à laquelle les coordonnées d'un
 * curseur se rapportent : celle que déclare la vue ouverte, sinon la popup.
 *
 * Celle de la popup ne peut pas être un nœud appartenant à une feature :
 * `FeatureKeepAlive` déplace son conteneur entre le corps de la popup et un
 * support caché, et `WidgetPopup` recrée son élément de défilement à chaque
 * ouverture. C'est donc le corps de la popup, ou la zone de contenu de l'accueil
 * quand rien n'est ouvert ; deux pairs n'échangeant de curseurs qu'au même
 * chemin, ils ont forcément la même.
 */

const SurfaceContext = createContext<CursorSurface | null>(null);

/** La surface courante, pour replacer les curseurs reçus. */
export function useLiveSurface(): CursorSurface | null {
    return useContext(SurfaceContext);
}

/** Plancher d'émission. Au-delà de ~20 Hz, l'œil ne gagne plus rien. */
const EMIT_FLOOR_MS = 50;

/** La touche qui ouvre la bulle, hors de tout champ de saisie. */
const OPEN_KEY = '/';

export function LiveProvider({
    container,
    view,
    children
}: {
    container: HTMLElement | null;
    /** La vue ouverte : seule la sienne compte parmi les surfaces déclarées. */
    view: string | null;
    children: ReactNode;
}) {
    const { epoch } = useWorkspaceState();
    const hidden = useHideLiveCursors();
    const workspace = useActiveWorkspace();
    const declared = useDeclaredSurface(view);
    const popup = useMemo(() => (container ? popupSurface(container) : null), [container]);
    const off = useCursorsOff(view);
    const surface: CursorSurface | null = surfaceInForce(declared, popup, off);
    const mute = surface === null;

    useEffect(() => {
        // Le store prend en charge la reconnexion ; ce qu'il ne peut pas voir sans
        // dépendre de React, c'est la bascule d'espace, d'où cette époque.
        refreshLive();
    }, [epoch]);

    const lastSentAt = useRef(0);
    const frame = useRef<number | null>(null);
    /**
     * Le dernier point vu, brut : `pointermove` dépasse la centaine d'événements
     * par seconde là où on n'en émet que vingt, donc la conversion et la lecture du
     * curseur effectif, qui interroge la mise en page, attendent la vidange.
     */
    const lastPoint = useRef<{ x: number; y: number; buttons: number } | null>(null);
    const hadCursor = useRef(false);

    // La coupure est réciproque : qui masque les curseurs des autres cesse d'émettre
    // le sien. Le nettoyage de cet effet, joué dès que le drapeau passe à vrai,
    // envoie déjà `cursor: null` : les pairs nous perdent dans le même tic.
    useEffect(() => {
        if (!surface || hidden) return;

        const { channel } = surface;
        const post = sealedPoster(surface.codec ?? null, sealCursor, (cursor) =>
            ws.post(LIVE_CURSOR_COMMAND, { cursor, channel })
        );

        // `clearTimeout` n'annule pas la vidange déjà passée à `requestAnimationFrame` :
        // sans ce drapeau, elle posterait une position de cette surface après son retrait.
        let stopped = false;

        const flush = (): void => {
            if (stopped) return;
            frame.current = null;
            lastSentAt.current = Date.now();

            const point = lastPoint.current;
            let cursor: LiveCursor | null = null;
            // Les coordonnées peuvent sortir de la popup (ses marges, les bords de
            // l'écran) et c'est voulu : on est toujours sur la même page, le
            // curseur doit continuer d'exister.
            const at = point ? surface.fromScreen(point.x, point.y) : null;
            if (point && at) {
                const candidate = { ...at, kind: cursorKindAt(point.x, point.y, (point.buttons & 1) !== 0) };
                // Hors des bornes, le serveur jetterait la trame : autant être parti.
                if (liveCursorSchema.safeParse(candidate).success) cursor = candidate;
            }
            hadCursor.current = cursor !== null;
            post(cursor);
        };

        const schedule = (): void => {
            if (frame.current !== null) return;
            const wait = Math.max(0, EMIT_FLOOR_MS - (Date.now() - lastSentAt.current));
            frame.current = window.setTimeout(() => requestAnimationFrame(flush), wait);
        };

        const onMove = (e: PointerEvent): void => {
            // Souris seulement : un doigt n'a pas de position au repos, et un curseur
            // figé là où quelqu'un a tapé se lit comme une présence qui n'existe plus.
            if (e.pointerType !== 'mouse') return;
            lastPoint.current = { x: e.clientX, y: e.clientY, buttons: e.buttons };
            rememberPointer(e.clientX, e.clientY);
            schedule();
        };

        const clear = (): void => {
            if (!hadCursor.current) return;
            lastPoint.current = null;
            schedule();
        };

        // Une surface s'annonce dès qu'elle prend effet : sans attendre un geste,
        // ses pairs nous comptent parmi eux, et nous recevons les leurs.
        resetLiveCursors(channel);
        schedule();

        window.addEventListener('pointermove', onMove, { passive: true });
        // Effacé quand le pointeur quitte la fenêtre, jamais la surface : sur la
        // surface, un pair dans la marge de la popup semblerait avoir disparu.
        document.documentElement.addEventListener('pointerleave', clear);
        // Un onglet caché ne doit pas laisser un curseur immobile chez les autres.
        document.addEventListener('visibilitychange', clear);

        return () => {
            stopped = true;
            window.removeEventListener('pointermove', onMove);
            document.documentElement.removeEventListener('pointerleave', clear);
            document.removeEventListener('visibilitychange', clear);
            if (frame.current !== null) clearTimeout(frame.current);
            frame.current = null;
            if (hadCursor.current) {
                post(null);
                lastSentAt.current = Date.now();
            }
            hadCursor.current = false;
        };
    }, [surface, hidden]);

    const sayCodec = surface?.codec ?? null;
    useEffect(() => {
        setSayCodec(sayCodec);
        return () => setSayCodec(null);
    }, [sayCodec]);

    const alone = aloneOn(surface, workspace);

    // La touche qui ouvre la bulle. Premier raccourci à une touche du client :
    // il vit ici, seul endroit qui a déjà les écouteurs de fenêtre, la surface et
    // le drapeau de coupure. Échap, lui, passe par la pile de `dismissLayer`.
    useEffect(() => {
        if (hidden || alone || mute) {
            closeCursorChat();
            return;
        }
        const onKey = (e: KeyboardEvent): void => {
            // `shiftKey` reste admis : sur un clavier français, « / » est une
            // majuscule.
            if (e.key !== OPEN_KEY || e.ctrlKey || e.metaKey || e.altKey) return;
            const target = e.target as HTMLElement | null;
            if (target?.isContentEditable) return;
            const tag = target?.tagName;
            if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
            e.preventDefault();
            openCursorChat();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [hidden, alone, mute]);

    return <SurfaceContext.Provider value={surface}>{children}</SurfaceContext.Provider>;
}

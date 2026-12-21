import { useSyncExternalStore } from 'react';
import type { SecretKeys } from '@deveye/types/crypto';

import { prepareRecoveryCode, type AccountConnection, type RecoveryRenewal } from '@/keys/account';
import type { Keyring } from '@/keys/ring';

/**
 * Le code de récupération à montrer, une fois, dans la fenêtre de la coquille.
 *
 * `enabled` : le chiffrement vient d'être allumé avec ce code, déjà posé.
 * `asked` : le compte a demandé un code neuf, posé à la confirmation.
 * `renewal` : personne n'a rien demandé. Un code que le serveur avait tiré, ou
 * qui ne couvre pas une clé du navigateur, ne sauverait pas tout d'un mot de
 * passe oublié : l'appareil en tire un neuf dès qu'il a la preuve du mot de
 * passe en main. L'ancien vaut jusqu'à « J'ai noté mon code ».
 */
export interface RecoveryCodeNotice {
    reason: 'enabled' | 'asked' | 'renewal';
    code: string;
    /** Pose le code. Absent quand il l'est déjà. */
    commit?: RecoveryRenewal['commit'];
    /** Un code existait déjà : celui-ci le remplace. */
    replaces: boolean;
    /** `renewal` : le code qu'il remplace avait été tiré par le serveur. */
    serverDrawn?: boolean;
    /** Le code vient d'être posé, ou la fenêtre fermée sur un code déjà posé. */
    onDone?: () => void;
}

/** Ce que devient la fenêtre : son code posé, écartée sans qu'il le soit, ou aucune fenêtre. */
export type RecoveryCodeOutcome = 'posed' | 'left' | 'none';

let notice: RecoveryCodeNotice | null = null;
/** Le code que personne n'a demandé, tant qu'il se prépare. */
let offering: Promise<void> | null = null;
const listeners = new Set<() => void>();
const closing = new Set<(outcome: 'posed' | 'left') => void>();

function set(next: RecoveryCodeNotice | null): void {
    notice = next;
    for (const fn of listeners) fn();
}

function settle(outcome: 'posed' | 'left'): void {
    set(null);
    const waiting = [...closing];
    closing.clear();
    for (const fn of waiting) fn(outcome);
}

const subscribe = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
};
const current = (): RecoveryCodeNotice | null => notice;

export function useRecoveryCodeNotice(): RecoveryCodeNotice | null {
    return useSyncExternalStore(subscribe, current, current);
}

export function showRecoveryCode(next: RecoveryCodeNotice): void {
    set(next);
}

/** Écarte la fenêtre sans que son code ait été posé. */
export function closeRecoveryCode(): void {
    settle('left');
}

/** Le code à l'écran est posé : ferme la fenêtre et prévient qui l'attendait. */
export function confirmRecoveryCode(): void {
    const done = notice?.onDone;
    settle('posed');
    done?.();
}

/** Le code à l'écran est-il celui que personne n'a demandé ? */
export function renewalShown(): boolean {
    return notice?.reason === 'renewal';
}

/**
 * Ce que devient la fenêtre ouverte, ou celle qui se prépare : pour ce qui ne
 * peut pas continuer tant que le code n'est pas noté.
 */
export async function recoveryCodeOutcome(): Promise<RecoveryCodeOutcome> {
    await offering;
    if (!notice) return 'none';
    return new Promise((resolve) => closing.add(resolve));
}

/**
 * Propose de refaire le code de récupération du compte derrière `conn`, s'il
 * ne couvre pas tout. `own` : les clés que le mot de passe vient de donner.
 * `onDone` : le code neuf vient d'être posé.
 */
export function offerRecoveryRenewal(
    conn: AccountConnection,
    ring: Keyring,
    own: SecretKeys,
    onDone?: () => void,
    prepare: typeof prepareRecoveryCode = prepareRecoveryCode
): Promise<void> {
    if (notice || offering) return Promise.resolve();
    const task = (async (): Promise<void> => {
        const { status } = await conn.send('secrecy.status', {});
        if (!status.recovery || (status.recovery.scheme === 'session' && !ring.uncovered)) return;
        const renewal = await prepare(conn, own);
        if (notice) return;
        set({
            reason: 'renewal',
            replaces: true,
            serverDrawn: status.recovery.scheme === 'legacy',
            onDone,
            ...renewal
        });
    })();
    // Avant que l'appelant ne reprenne la main : une offre suivante ne trouve plus celle-ci en cours.
    const over = (): void => {
        if (offering === quiet) offering = null;
    };
    const quiet: Promise<void> = task.then(over, over);
    offering = quiet;
    return task;
}

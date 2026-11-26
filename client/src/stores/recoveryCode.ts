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
    /** Le code vient d'être posé, ou la fenêtre fermée sur un code déjà posé. */
    onDone?: () => void;
}

let notice: RecoveryCodeNotice | null = null;
let preparing = false;
const listeners = new Set<() => void>();

function set(next: RecoveryCodeNotice | null): void {
    notice = next;
    for (const fn of listeners) fn();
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

export function closeRecoveryCode(): void {
    set(null);
}

/**
 * Propose de refaire le code de récupération du compte derrière `conn`, s'il
 * ne couvre pas tout. `own` : les clés que le mot de passe vient de donner.
 * `onDone` : le code neuf vient d'être posé.
 */
export async function offerRecoveryRenewal(
    conn: AccountConnection,
    ring: Keyring,
    own: SecretKeys,
    onDone?: () => void,
    prepare: typeof prepareRecoveryCode = prepareRecoveryCode
): Promise<void> {
    if (notice || preparing) return;
    const { status } = await conn.send('secrecy.status', {});
    if (!status.recovery || (status.recovery.scheme === 'session' && !ring.uncovered)) return;
    preparing = true;
    try {
        const renewal = await prepare(conn, own);
        if (!notice) set({ reason: 'renewal', replaces: true, onDone, ...renewal });
    } finally {
        preparing = false;
    }
}

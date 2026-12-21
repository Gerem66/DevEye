import type { Keyring } from './ring';

/** Le compte n'a pas noté le code de récupération qui couvrirait ses clés : rien ne se scelle d'ici là. */
export class RecoveryCodePendingError extends Error {
    /** Un refus dont la phrase se suffit : `humanizeError` la montre telle quelle. */
    readonly code = 'conflict';

    constructor(
        message = 'Notez d’abord votre nouveau code de récupération : sans lui, un mot de passe oublié vous ferait perdre ce que vous écririez ici.'
    ) {
        super(message);
        this.name = 'RecoveryCodePendingError';
    }
}

export interface RecoveryCoverDeps {
    /** Les clés du compte que l'onglet tient, `null` s'il ne garde rien. */
    held: (instanceId: number | null) => Keyring | null;
    /** Les relit d'abord. */
    reread: (instanceId: number | null) => Promise<Keyring | null>;
    /** Le compte a un code de récupération qui ne couvre pas ces clés. */
    lags: (instanceId: number | null, ring: Keyring) => Promise<boolean>;
    /** Ce que devient la fenêtre du code, ouverte ou en préparation. */
    outcome: () => Promise<'posed' | 'left' | 'none'>;
    /** Redemande le mot de passe : sa preuve tire un code neuf, proposé avant qu'elle se résolve. */
    reask: () => Promise<Keyring>;
    /** Le code à l'écran est celui que personne n'a demandé. */
    renewalShown: () => boolean;
    closeRenewal: () => void;
}

export interface RecoveryCover {
    /**
     * Rend les clés du compte une fois que son code de récupération les
     * couvre. Tant qu'il ne les couvre pas, fait noter un code neuf : la
     * fenêtre déjà ouverte, sinon le mot de passe redemandé pour en tirer un.
     * Lève {@link RecoveryCodePendingError} quand le compte ne l'a pas noté.
     */
    cover(instanceId: number | null, ring: Keyring): Promise<Keyring>;
    /**
     * Un autre onglet, ou un autre appareil, a pu poser un code : l'onglet
     * relit des clés qu'il croit sans copie, et le code que personne n'a
     * demandé ici, qui remplacerait le sien, s'efface.
     */
    catchUp(instanceId: number | null): Promise<void>;
}

export function createRecoveryCover(deps: RecoveryCoverDeps): RecoveryCover {
    const running = new Map<number | null, Promise<Keyring>>();

    async function run(instanceId: number | null, ring: Keyring): Promise<Keyring> {
        let now = (await deps.reread(instanceId)) ?? ring;
        if (!(await deps.lags(instanceId, now))) return now;
        let outcome = await deps.outcome();
        if (outcome === 'none') {
            now = await deps.reask();
            if (!(await deps.lags(instanceId, now))) return now;
            outcome = await deps.outcome();
        }
        const held = await deps.reread(instanceId);
        if (held) {
            if (await deps.lags(instanceId, held)) throw new RecoveryCodePendingError();
            return held;
        }
        if (outcome !== 'posed') throw new RecoveryCodePendingError();
        // « À chaque action » : l'onglet ne garde rien à relire, et le code posé couvre ces clés.
        return { ...now, uncovered: false };
    }

    return {
        cover(instanceId, ring) {
            let task = running.get(instanceId);
            if (!task) {
                const started = run(instanceId, ring).finally(() => {
                    if (running.get(instanceId) === started) running.delete(instanceId);
                });
                task = started;
                running.set(instanceId, started);
            }
            return task;
        },
        async catchUp(instanceId) {
            if (!deps.renewalShown() && deps.held(instanceId)?.uncovered !== true) return;
            const ring = await deps.reread(instanceId);
            if (ring && deps.renewalShown() && !(await deps.lags(instanceId, ring))) deps.closeRenewal();
        }
    };
}

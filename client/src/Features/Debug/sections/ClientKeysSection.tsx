import { useEffect, useState, useSyncExternalStore } from 'react';
import { openSealed, seal } from '@deveye/types/crypto';

import { ws } from '@/api/ws';
import Button from '@/Components/Button';
import { cryptoProvider } from '@/crypto/provider';
import { keyAgent } from '@/keys/agent';
import type { KeyAgent, KeySource } from '@/keys/keyAgent';
import type { Keyring } from '@/keys/ring';
import { getActiveInstanceId } from '@/stores/workspace';
import styles from '../Debug.module.css';

const SOURCE: Record<KeySource, string> = {
    password: 'Ouvert par le mot de passe saisi dans cet onglet',
    tab: 'Reçu d’un autre onglet de la session',
    server: 'Remis par le serveur, qui garde ces clés'
};

/** Scelle une phrase sous la clé courante du trousseau et la rouvre : dit si la clé sert vraiment. */
async function roundTrip(ring: Keyring): Promise<boolean> {
    const key = ring.keys.get(ring.current);
    if (!key) return false;
    const provider = await cryptoProvider();
    const blob = await seal(provider, key, ring.current, 'aller-retour', 'debug');
    return (await openSealed(provider, (kid) => ring.keys.get(kid) ?? null, blob, 'debug')) === 'aller-retour';
}

/** Ce qui, dans l'espace personnel du compte, n'est pas encore sous sa clé courante. */
interface Pending {
    legacy: number;
    stale: number;
}

const askPending = (): Promise<Pending> => ws.send('clientKeys.pending', {});

function pendingText({ legacy, stale }: Pending): string {
    if (legacy + stale === 0) return 'Rien : tout est sous la clé courante';
    return [
        legacy > 0 ? `${legacy} restée${legacy > 1 ? 's' : ''} sous un étage du serveur` : null,
        stale > 0 ? `${stale} sous une clé en retrait` : null
    ]
        .filter((part) => part !== null)
        .join(', ');
}

interface Props {
    agent?: Pick<KeyAgent, 'keyring' | 'held' | 'forget' | 'subscribe'>;
    instanceId?: () => number | null;
    probe?: (ring: Keyring) => Promise<boolean>;
    pending?: () => Promise<Pending>;
}

/**
 * Les clés du navigateur du compte, telles que cet onglet les tient. « Oublier »
 * remet l'onglet dans l'état d'une page rechargée : la demande suivante passe
 * par un autre onglet de la session, sinon par le mot de passe.
 */
export default function ClientKeysSection({
    agent = keyAgent,
    instanceId = getActiveInstanceId,
    probe = roundTrip,
    pending = askPending
}: Props) {
    const held = useSyncExternalStore(agent.subscribe, () => agent.held(instanceId()));
    const [busy, setBusy] = useState(false);
    const [works, setWorks] = useState<boolean | null>(null);
    const [error, setError] = useState<string | null>(null);

    const open = (): void => {
        setBusy(true);
        setError(null);
        setWorks(null);
        agent
            .keyring()
            .then(probe)
            .then(setWorks, (e: unknown) => {
                const cancelled = (e as { code?: unknown } | null)?.code === 'locked';
                setError(cancelled ? 'Mot de passe non saisi : le trousseau reste fermé.' : (e as Error).message);
            })
            .finally(() => setBusy(false));
    };

    const forget = (): void => {
        agent.forget(instanceId());
        setWorks(null);
        setError(null);
    };

    const ring = held?.ring ?? null;
    const retiring = ring ? ring.keys.size - 1 : 0;

    // Relu à chaque trousseau reçu : la passe de conversion part au même moment, et finit en quelques instants.
    const [left, setLeft] = useState<Pending | null>(null);
    useEffect(() => {
        setLeft(null);
        if (!ring) return;
        let cancelled = false;
        const read = (): void =>
            void pending().then(
                (counts) => !cancelled && setLeft(counts),
                () => undefined
            );
        read();
        const again = setTimeout(read, 3000);
        return () => {
            cancelled = true;
            clearTimeout(again);
        };
    }, [ring, pending]);

    return (
        <section className={styles.section}>
            <div className={styles.sectionHead}>
                <span className={styles.sectionLabel}>Clés du navigateur de ce compte</span>
                <div className={styles.actions}>
                    {held && (
                        <Button variant='secondary' onClick={forget} disabled={busy}>
                            Oublier
                        </Button>
                    )}
                    <Button icon='key' onClick={open} disabled={busy}>
                        {busy ? 'Ouverture…' : 'Ouvrir'}
                    </Button>
                </div>
            </div>
            <p className={styles.sectionHint}>
                Ces clés ne vivent que dans la mémoire de l’onglet. Avec le chiffrement par mot de passe, le serveur ne
                sait pas les ouvrir ; sans lui, il en garde une copie.
            </p>
            {error && <div className={styles.errorBanner}>{error}</div>}
            <div className={styles.card}>
                <div className={styles.tableScroll}>
                    <table className={styles.table}>
                        <tbody>
                            <tr>
                                <td>Trousseau</td>
                                <td>{held ? SOURCE[held.source] : 'Fermé dans cet onglet'}</td>
                            </tr>
                            {ring && (
                                <>
                                    <tr>
                                        <td>Clé courante</td>
                                        <td>
                                            n° {ring.current},{' '}
                                            {ring.held ? 'gardée par le serveur' : 'hors de portée du serveur'}
                                        </td>
                                    </tr>
                                    <tr>
                                        <td>Clés en retrait</td>
                                        <td>{retiring === 0 ? 'Aucune' : retiring}</td>
                                    </tr>
                                    {left && (
                                        <tr>
                                            <td>Cellules à passer sous la clé courante</td>
                                            <td>
                                                <span
                                                    className={
                                                        left.legacy + left.stale === 0 ? styles.passed : undefined
                                                    }
                                                >
                                                    {pendingText(left)}
                                                </span>
                                            </td>
                                        </tr>
                                    )}
                                    {!ring.held && (
                                        <tr>
                                            <td>Copie sous le code de récupération</td>
                                            <td>
                                                <span className={ring.uncovered ? styles.failed : styles.passed}>
                                                    {ring.uncovered ? 'Il en manque' : 'Chaque clé a la sienne'}
                                                </span>
                                            </td>
                                        </tr>
                                    )}
                                    {!ring.held && (
                                        <tr>
                                            <td>Paire de clés du compte</td>
                                            <td>
                                                {ring.identity ? (
                                                    <code>{ring.identity.fingerprint}</code>
                                                ) : (
                                                    <span className={styles.failed}>Absente ou illisible</span>
                                                )}
                                            </td>
                                        </tr>
                                    )}
                                </>
                            )}
                            {held && works !== null && (
                                <tr>
                                    <td>Sceller puis rouvrir sous la clé courante</td>
                                    <td>
                                        <span className={works ? styles.passed : styles.failed}>
                                            {works ? 'Réussi' : 'Échoué'}
                                        </span>
                                    </td>
                                </tr>
                            )}
                        </tbody>
                    </table>
                </div>
            </div>
        </section>
    );
}

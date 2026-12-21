import { useEffect, useState, useSyncExternalStore } from 'react';
import { maybeFeatureDescriptor, type FeatureId } from '@deveye/types';
import { openSealed, seal } from '@deveye/types/crypto';

import { ws } from '@/api/ws';
import Button from '@/Components/Button';
import { cryptoProvider } from '@/crypto/provider';
import { keyAgent } from '@/keys/agent';
import type { KeyAgent, KeySource } from '@/keys/keyAgent';
import type { Keyring } from '@/keys/ring';
import { useResourceVersion } from '@/stores/invalidation';
import { getActiveInstanceId, useActiveWorkspace } from '@/stores/workspace';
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

/** Une fonctionnalité de l'espace actif chiffrée de bout en bout, vue de ce compte. */
interface SealedFeature {
    feature: string;
    current: number;
    /** Ce compte a son exemplaire de la clé courante. */
    mine: boolean;
    holders: number;
    stale: number;
    /** Les clés d'avant dont ce compte garde un exemplaire, tant qu'il reste des cellules dessous. */
    retiring: number;
    /** Un membre qui détenait la clé a perdu son droit : elle attend son renouvellement. */
    renewalDue: boolean;
    /** Un appareil tient le bail sur cette clé. */
    renewing: boolean;
}

const askSealed = async (): Promise<SealedFeature[]> =>
    (await ws.send('memberKeys.mine', {})).features.map((f) => ({
        feature: f.feature,
        current: f.current,
        mine: f.copies.some((copy) => copy.kid === f.current),
        holders: f.holders.length,
        stale: f.stale,
        retiring: f.copies.filter((copy) => copy.state === 'retiring').length,
        renewalDue: f.renewalDue !== null,
        renewing: f.renewing !== null
    }));

function holderText(mine: boolean, holders: number): string {
    if (!mine) return `ce compte l’attend de ${holders} membre${holders > 1 ? 's' : ''}`;
    const others = holders - 1;
    if (others === 0) return 'ce compte est seul à en avoir un exemplaire';
    return `ce compte en a un exemplaire, comme ${others} autre${others > 1 ? 's' : ''}`;
}

function sealedText({ current, mine, holders, stale, retiring, renewalDue, renewing }: SealedFeature): string {
    const parts = [`n° ${current}`, holderText(mine, holders)];
    if (stale > 0) parts.push(`${stale} cellule${stale > 1 ? 's' : ''} à passer sous cette clé`);
    if (retiring > 0) parts.push(`${retiring} clé${retiring > 1 ? 's' : ''} d’avant encore en main`);
    if (renewalDue) parts.push('à renouveler');
    if (renewing) parts.push('un appareil y travaille');
    return parts.join(', ');
}

interface Props {
    agent?: Pick<KeyAgent, 'keyring' | 'held' | 'forget' | 'subscribe'>;
    instanceId?: () => number | null;
    probe?: (ring: Keyring) => Promise<boolean>;
    pending?: () => Promise<Pending>;
    sealed?: () => Promise<SealedFeature[]>;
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
    pending = askPending,
    sealed = askSealed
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

    // Les clés que les membres de l'espace actif se transmettent : relues quand l'espace change, ici ou chez un autre.
    const workspaceId = useActiveWorkspace()?.id ?? null;
    const sealedVersion = useResourceVersion('memberKeys.mine');
    const [endToEnd, setEndToEnd] = useState<SealedFeature[]>([]);
    useEffect(() => {
        let cancelled = false;
        void sealed().then(
            (features) => !cancelled && setEndToEnd(features),
            () => !cancelled && setEndToEnd([])
        );
        return () => {
            cancelled = true;
        };
    }, [sealed, workspaceId, sealedVersion]);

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
                            {endToEnd.map((entry) => (
                                <tr key={entry.feature}>
                                    <td>
                                        Clé des membres :{' '}
                                        {maybeFeatureDescriptor(entry.feature as FeatureId)?.label ?? entry.feature}
                                    </td>
                                    <td>
                                        <span className={entry.mine ? undefined : styles.failed}>
                                            {sealedText(entry)}
                                        </span>
                                    </td>
                                </tr>
                            ))}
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

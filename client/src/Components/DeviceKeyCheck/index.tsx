import type { ReactNode } from 'react';

import { useDeviceKey, type DeviceKeyView } from '@/agentChannel/deviceKey';
import Button from '@/Components/Button';
import Term from '@/Components/Term';
import styles from './style.module.css';

/**
 * La clé d'une machine telle qu'on la compare : son empreinte, ce que ce
 * navigateur en sait, et le geste qui dit « j'ai comparé sur la machine ». À
 * poser là où quelque chose va être chiffré pour une machine, et sur sa fiche.
 * Rien tant que la clé se lit ; `fallback` quand l'agent n'en a pas annoncé.
 */
export default function DeviceKeyCheck({
    deviceId,
    className,
    title = true,
    fallback = null,
    read = useDeviceKey
}: {
    deviceId: string;
    className?: string;
    /** Le libellé « Clé de la machine » au-dessus : à retirer quand l'écran le dit déjà. */
    title?: boolean;
    fallback?: ReactNode;
    read?: (deviceId: string) => DeviceKeyView;
}) {
    const view = read(deviceId);
    if (view.status === 'loading' || view.status === 'error') return null;
    if (view.status === 'none') return <>{fallback}</>;
    return (
        <div className={className ? `${styles.root} ${className}` : styles.root} data-status={view.status}>
            {title && (
                <span className={styles.title}>
                    <Term id='deviceKey'>Clé de la machine</Term>
                </span>
            )}
            <code className={styles.fingerprint}>{view.fingerprint}</code>
            {view.status === 'verified' && (
                <span className={styles.state}>
                    <span className='icon icon-check-circle' />
                    Comparée sur la machine
                </span>
            )}
            {view.status === 'unverified' && (
                <span className={styles.state}>À comparer avec celle que la machine affiche.</span>
            )}
            {view.status === 'changed' && (
                <p className={styles.warning} role='alert'>
                    Ce n’est plus la clé que ce navigateur connaissait pour cette machine. C’est normal après une
                    réinstallation de l’agent. Sinon, comparez-la avant de lui confier quoi que ce soit.
                </p>
            )}
            {view.status !== 'verified' && (
                <Button variant='secondary' onClick={view.confirm}>
                    J’ai comparé sur la machine
                </Button>
            )}
        </div>
    );
}

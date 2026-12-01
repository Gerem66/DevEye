import { useDeviceKey, type DeviceKeyView } from '@/agentChannel/deviceKey';
import Term from '@/Components/Term';
import styles from './style.module.css';

/**
 * La mention discrète de ce qui passe chiffré jusqu'à une machine, à poser sur
 * l'écran qui ouvre un canal vers son agent (un terminal). Elle dit aussi ce
 * que ce navigateur sait de la clé de la machine, dont la garantie dépend :
 * comparée, pas encore, ou changée. Rien tant que la clé se lit, ni quand
 * l'agent n'en a pas annoncé.
 */
export default function DeviceChannelNote({
    deviceId,
    className,
    read = useDeviceKey
}: {
    deviceId: string;
    className?: string;
    read?: (deviceId: string) => DeviceKeyView;
}) {
    const view = read(deviceId);
    if (view.status === 'loading' || view.status === 'error' || view.status === 'none') return null;
    return (
        <span className={className ? `${styles.root} ${className}` : styles.root} data-status={view.status}>
            <span className='icon icon-lock' aria-hidden='true' />
            <Term id='deviceChannel'>Chiffré jusqu’à la machine</Term>
            {view.status === 'unverified' && <span className={styles.key}>clé non comparée</span>}
            {view.status === 'changed' && <span className={styles.key}>clé changée</span>}
        </span>
    );
}

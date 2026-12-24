import { motion, AnimatePresence } from 'framer-motion';
import { useLocalUser } from '@/stores/currentUser';
import { useServerStatus } from '@/stores/serverStatus';
import { canModerate, type BootTask } from '@deveye/types';
import styles from './DeploymentStatus.module.css';

/** The task worth showing: errors first, then a warning, then the in-flight one. */
function pickPrimary(tasks: BootTask[]): BootTask | null {
    return (
        tasks.find((t) => t.state === 'error') ??
        tasks.find((t) => t.state === 'warning') ??
        tasks.find((t) => t.state !== 'done') ??
        null
    );
}

/**
 * Discreet topbar zone shown only while the server isn't ready: progress and,
 * crucially, errors/warnings before the related feature is used. Once
 * everything is `done` it disappears; a terminal `warning` stays as a calm
 * amber chip.
 *
 * For those who run this instance only: an ordinary account can act on none
 * of it. The chip is not mounted for them, so their browser never polls
 * `/api/status` on its behalf.
 */
export function DeploymentStatus() {
    const user = useLocalUser();
    return user && canModerate(user.role) ? <DeploymentChip /> : null;
}

function DeploymentChip() {
    const status = useServerStatus();
    const visible = status !== null && !status.ready;
    const primary = visible ? pickPrimary(status.tasks) : null;
    const isError = primary?.state === 'error';
    const isWarning = primary?.state === 'warning';
    // A static (non-spinner) icon + always-revealed text for the terminal states.
    const settled = isError || isWarning;
    // The bar shows only once there's a numeric progress (download started);
    // while waiting/building it stays null → loader only, and the settled states
    // carry no bar.
    const hasBar = !!primary && !settled && primary.progress !== null;

    return (
        <AnimatePresence>
            {visible && primary && (
                <motion.div
                    className={`${styles.zone} ${isError ? styles.error : ''} ${isWarning ? styles.warning : ''}`}
                    initial={{ opacity: 0, width: 0 }}
                    animate={{ opacity: 1, width: 'auto' }}
                    exit={{ opacity: 0, width: 0 }}
                    transition={{ duration: 0.25, ease: [0.22, 1, 0.36, 1] }}
                    role='status'
                    aria-live='polite'
                    title={primary.error ?? primary.detail ?? primary.label}
                >
                    <span className={`icon ${settled ? 'icon-info' : `icon-spinner ${styles.spin}`} ${styles.icon}`} />
                    {/* Text is hidden during normal progress and revealed on hover
                        (see CSS) — a settled warning/error keeps it shown. The inner
                        wrapper is the clip surface for the grid reveal animation. */}
                    <span className={styles.text}>
                        <span className={styles.textInner}>
                            <span className={styles.label}>
                                {isError ? 'Problème de déploiement' : isWarning ? 'Agents non à jour' : primary.label}
                            </span>
                            {(primary.error ?? primary.detail) && (
                                <span className={styles.detail}>{primary.detail ?? primary.error}</span>
                            )}
                        </span>
                    </span>
                    {hasBar && (
                        <span className={styles.bar}>
                            <span
                                className={styles.barFill}
                                style={{ width: `${Math.round((primary.progress ?? 0) * 100)}%` }}
                            />
                        </span>
                    )}
                </motion.div>
            )}
        </AnimatePresence>
    );
}

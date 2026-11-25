import { useState } from 'react';
import { hostSubtle } from '@deveye/types/crypto';

import Button from '@/Components/Button';
import SegmentedControl from '@/Components/SegmentedControl';
import { formatMs } from '../format';
import styles from '../Debug.module.css';
import type { CryptoBenchReport, TabHandOff } from './cryptoBench';

type Kind = CryptoBenchReport['provider'];

/** Le banc, chargé à la demande : ni le worker Argon2 ni le repli ne pèsent sur la page tant qu'on ne mesure pas. */
async function measureHere(kind: Kind): Promise<CryptoBenchReport> {
    const [{ runCryptoBench }, { argon2id }, provider] = await Promise.all([
        import('./cryptoBench'),
        import('@/crypto/argon2'),
        kind === 'pure'
            ? import('@deveye/types/crypto/pure').then((pure) => pure.pureProvider())
            : import('@/crypto/provider').then((own) => own.cryptoProvider())
    ]);
    return runCryptoBench({ provider, argon2id, now: () => performance.now() });
}

const CHECK_LABEL: Record<string, string> = {
    'AES-256-GCM refuses altered bytes': 'AES-256-GCM, refus d’octets modifiés',
    'Key derivation': 'Clés tirées du mot de passe',
    'Sealed cell': 'Cellule scellée',
    'Wrapped key': 'Clé emballée'
};

const ARGON2_LABEL: Record<CryptoBenchReport['argon2'][number]['id'], string> = {
    standard: 'Clé tirée du mot de passe, 64 Mio et 3 passes',
    light: 'Clé tirée du mot de passe, 46 Mio et 1 passe'
};

const TIMING_LABEL: Record<CryptoBenchReport['timings'][number]['id'], string> = {
    seal: 'Sceller 1 Mio',
    open: 'Ouvrir 1 Mio',
    hkdf: 'Dériver une clé d’une autre',
    x25519: 'Échanger une clé avec un pair'
};

const TABS: Record<TabHandOff, { text: string; ok: boolean }> = {
    usable: { text: 'Elle y arrive, et ouvre ce qu’elle a scellé', ok: true },
    unusable: { text: 'Elle y arrive, mais n’ouvre plus rien', ok: false },
    refused: { text: 'Le navigateur refuse de l’envoyer', ok: false },
    silent: { text: 'Elle n’arrive jamais', ok: false },
    none: { text: 'Ce navigateur n’a pas de canal entre onglets', ok: false }
};

interface Props {
    /** Les fonctions de chiffrement du navigateur sont disponibles : fausses sur une page servie en http. */
    native?: boolean;
    measure?: (kind: Kind) => Promise<CryptoBenchReport>;
}

/**
 * Ce que ce navigateur sait faire du chiffrement que l'app lui demandera, et
 * en combien de temps. Tout se mesure sur l'appareil : rien ne part au serveur.
 */
export default function CryptoSection({ native = hostSubtle() !== null, measure = measureHere }: Props) {
    const [kind, setKind] = useState<Kind>(native ? 'webcrypto' : 'pure');
    const [running, setRunning] = useState(false);
    const [report, setReport] = useState<CryptoBenchReport | null>(null);
    const [error, setError] = useState<string | null>(null);

    const launch = (): void => {
        setRunning(true);
        setError(null);
        measure(kind)
            .then(setReport, (e: unknown) => {
                setReport(null);
                setError(e instanceof Error ? e.message : 'La mesure a échoué.');
            })
            .finally(() => setRunning(false));
    };

    const failed = report?.checks.filter((check) => !check.ok) ?? [];
    const tabs = report ? TABS[report.tabs] : null;

    return (
        <>
            <section className={styles.section}>
                <div className={styles.sectionHead}>
                    <span className={styles.sectionLabel}>Chiffrement dans le navigateur</span>
                    <div className={styles.actions}>
                        {native && (
                            <SegmentedControl
                                value={kind}
                                onChange={setKind}
                                disabled={running}
                                aria-label='Fonctions de chiffrement à mesurer'
                                options={[
                                    { value: 'webcrypto', label: 'Navigateur', title: 'Les fonctions du navigateur' },
                                    {
                                        value: 'pure',
                                        label: 'Repli',
                                        title: 'Le repli en JavaScript, celui d’une page servie en http'
                                    }
                                ]}
                            />
                        )}
                        <Button icon='play' onClick={launch} disabled={running}>
                            {running ? 'Mesure…' : 'Mesurer'}
                        </Button>
                    </div>
                </div>
                <p className={styles.sectionHint}>
                    Ce que ce navigateur sait faire du chiffrement de DevEye, et en combien de temps. Tout se mesure sur
                    cet appareil : rien ne part au serveur. À lancer sur le plus lent de vos appareils.
                </p>
                {!native && (
                    <div className={styles.warningBanner}>
                        Cette page est servie en http : le navigateur retient ses fonctions de chiffrement, et DevEye
                        emploie leur repli en JavaScript. Une clé y reste lisible par un script de la page. En https, le
                        navigateur la garde hors de portée.
                    </div>
                )}
                {error && <div className={styles.errorBanner}>{error}</div>}
            </section>

            {report && tabs && (
                <section className={styles.section}>
                    <div className={styles.sectionHead}>
                        <span className={styles.sectionLabel}>
                            {report.provider === 'webcrypto' ? 'Avec les fonctions du navigateur' : 'Avec le repli'}
                        </span>
                    </div>
                    <div className={styles.card}>
                        <div className={styles.tableScroll}>
                            <table className={styles.table}>
                                <thead>
                                    <tr>
                                        <th>Mesure</th>
                                        <th>Résultat</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    <tr>
                                        <td>
                                            Réponses connues
                                            {failed.map((check) => (
                                                <div key={check.name} className={styles.rowMeta}>
                                                    {CHECK_LABEL[check.name] ?? check.name} : {check.detail}
                                                </div>
                                            ))}
                                        </td>
                                        <td>
                                            <span className={failed.length === 0 ? styles.passed : styles.failed}>
                                                {report.checks.length - failed.length} sur {report.checks.length}
                                            </span>
                                        </td>
                                    </tr>
                                    {report.argon2.map((run) => (
                                        <tr key={run.id}>
                                            <td>
                                                {ARGON2_LABEL[run.id]}
                                                <div className={styles.rowMeta}>
                                                    {run.ms === null
                                                        ? `Le calcul a échoué : ${run.error ?? 'sans raison donnée'}`
                                                        : run.matches
                                                          ? 'La même que le serveur tirerait'
                                                          : 'Différente de celle que le serveur tirerait'}
                                                </div>
                                            </td>
                                            <td>
                                                <span className={run.matches ? undefined : styles.failed}>
                                                    {formatMs(run.ms)}
                                                </span>
                                            </td>
                                        </tr>
                                    ))}
                                    {report.timings.map((timing) => (
                                        <tr key={timing.id}>
                                            <td>{TIMING_LABEL[timing.id]}</td>
                                            <td>{timing.ms < 0.1 ? 'moins de 0,1 ms' : formatMs(timing.ms)}</td>
                                        </tr>
                                    ))}
                                    <tr>
                                        <td>Une clé confiée à un autre onglet</td>
                                        <td>
                                            <span className={tabs.ok ? styles.passed : styles.failed}>{tabs.text}</span>
                                        </td>
                                    </tr>
                                </tbody>
                            </table>
                        </div>
                    </div>
                </section>
            )}
        </>
    );
}

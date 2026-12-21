import type { ReactNode } from 'react';
import type { FeatureManifest } from '@deveye/types/sdk';

import Button from '@/Components/Button';
import { FeatureSettingsButton } from '@/Components/FeatureSettings';
import Term from '@/Components/Term';
import { useKeyLook } from '@/keys/useClientKey';
import { requestOpenView } from '@/stores/viewRequest';
import { useActiveWorkspace } from '@/stores/workspace';
import styles from './ClientKeyGate.module.css';

interface Props {
    manifest: Pick<FeatureManifest, 'id'>;
    /** Ce que la clé protège, avec son démonstratif : « ce coffre ». */
    what: string;
    children: ReactNode;
}

/**
 * La porte d'une fonctionnalité qui peut être chiffrée de bout en bout dans un
 * espace partagé. Elle laisse passer quand l'onglet tient la clé, ou n'a plus
 * que le mot de passe à donner ; sinon elle dit ce qui manque, à la place de
 * la vue : un membre doit transmettre la clé, ou ce compte ne peut pas la
 * recevoir.
 */
export default function ClientKeyGate({ manifest, what, children }: Props) {
    const { look, failed } = useKeyLook(manifest.id, 'workspace');
    const members = useActiveWorkspace()?.users;
    // Une lecture en échec laisse passer : la vue dira elle-même ce qui ne se charge pas.
    if (failed) return <>{children}</>;
    if (!look) return null;
    const { status } = look;
    if (status.state === 'ready' || status.state === 'locked') return <>{children}</>;

    if (status.state === 'waiting') {
        const holders = status.holders.flatMap((id) => members?.find((m) => m.id === id)?.username ?? []);
        return (
            <div className={styles.gate} role='status'>
                <span className={`icon icon-lock ${styles.icon}`} aria-hidden='true' />
                <h2 className={styles.title}>En attente de la clé</h2>
                <p>
                    Le contenu de {what} est <Term id='endToEnd'>chiffré de bout en bout</Term>. Un membre qui en
                    détient la clé doit vous la transmettre : cela se fait dès que l’un d’eux déverrouille sa session.
                </p>
                {holders.length > 0 && (
                    <p className={styles.holders}>
                        {holders.length > 1 ? 'Ils la détiennent' : 'Détient la clé'} : {holders.join(', ')}.
                    </p>
                )}
            </div>
        );
    }

    if (status.reason === 'passwordEncryption') {
        return (
            <div className={styles.gate} role='status'>
                <span className={`icon icon-lock ${styles.icon}`} aria-hidden='true' />
                <h2 className={styles.title}>Chiffrement par mot de passe requis</h2>
                <p>
                    La clé de {what} ne peut vous être confiée que si votre compte est protégé par votre mot de passe.
                    Sans cela, le serveur garderait une copie de votre clé.
                </p>
                <Button onClick={() => requestOpenView('security')}>Ouvrir Sécurité</Button>
            </div>
        );
    }

    if (status.reason === 'unsupported') {
        return (
            <div className={styles.gate} role='status'>
                <span className={`icon icon-lock ${styles.icon}`} aria-hidden='true' />
                <h2 className={styles.title}>Navigateur non pris en charge</h2>
                <p>Ce navigateur ne sait pas ouvrir la clé de {what}. Essayez avec un navigateur récent.</p>
            </div>
        );
    }

    return (
        <div className={styles.gate} role='status'>
            <span className={`icon icon-lock ${styles.icon}`} aria-hidden='true' />
            <h2 className={styles.title}>Clé introuvable</h2>
            <p>
                La clé de {what} ne s’ouvre plus depuis votre compte. Si aucun autre membre ne la détient, son contenu
                est perdu.
            </p>
            <p>
                Dans les réglages, onglet Chiffrement, un membre qui gère l’espace peut alors abandonner cette clé :{' '}
                {what} redevient utilisable, sans ce qu’il contenait.
            </p>
            {/* Derrière la porte, le bouton de la vue est hors d'atteinte. */}
            <FeatureSettingsButton
                scope={{ kind: 'feature', feature: manifest.id }}
                initialSection='memberKeys'
                label='Ouvrir les réglages'
            />
        </div>
    );
}

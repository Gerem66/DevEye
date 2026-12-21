import { useState, useSyncExternalStore } from 'react';

import { errorNote } from '@/api/useResource';
import Button from '@/Components/Button';
import { ConfirmDialog, type ConfirmRequest } from '@/Components/ConfirmDialog';
import CopyButton from '@/Components/CopyButton';
import type { ErrorNoteInput } from '@/Components/ErrorNote';
import Term from '@/Components/Term';
import { keyAgent } from '@/keys/agent';
import type { KeyAgent } from '@/keys/keyAgent';
import type { Keyring } from '@/keys/ring';
import { withSecrecy } from '@/stores/secrecy';
import { getActiveInstanceId } from '@/stores/workspace';
import { Row } from './Row';
import styles from './Security.module.css';

interface Props {
    agent?: Pick<KeyAgent, 'keyring' | 'refresh' | 'held' | 'subscribe' | 'replaceIdentity'>;
    instanceId?: () => number | null;
}

/**
 * La clé du compte, par son empreinte : celle que les membres d'un espace
 * partagé lisent à côté du nom. Elle ne se lit que sur les clés que l'onglet
 * a ouvertes, donc après le mot de passe. Une clé que ce mot de passe n'ouvre
 * plus se remplace ici par une neuve.
 */
export function IdentityRow({ agent = keyAgent, instanceId = getActiveInstanceId }: Props) {
    const held = useSyncExternalStore(agent.subscribe, () => agent.held(instanceId()));
    // Un compte qui redonne son mot de passe à chaque action ne laisse rien à l'onglet : ce qu'il vient d'ouvrir reste ici.
    const [opened, setOpened] = useState<Keyring | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<ErrorNoteInput | null>(null);
    const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);

    const ring = held?.ring ?? opened;
    const identity = ring?.identity ?? null;
    const unreadable = !identity && ring?.identityUnreadable === true;

    const read = (): void => {
        setBusy(true);
        setError(null);
        const task = held ? agent.refresh(instanceId()).then(() => null) : agent.keyring();
        task.then(
            (fresh) => fresh && setOpened(fresh),
            (e: unknown) => {
                // L'invite du mot de passe refermée n'est pas une panne.
                if ((e as { code?: unknown } | null)?.code === 'locked') return;
                setError(errorNote(e, 'La clé de votre compte n’a pas pu être lue.'));
            }
        ).finally(() => setBusy(false));
    };

    const replace = (): void => {
        setBusy(true);
        setError(null);
        withSecrecy(() => agent.replaceIdentity())
            .then(setOpened, (e: unknown) => {
                if ((e as { code?: unknown } | null)?.code === 'locked') return;
                setError(errorNote(e, 'La clé de votre compte n’a pas pu être remplacée.'));
            })
            .finally(() => setBusy(false));
    };

    const askReplace = (): void =>
        setConfirm({
            title: 'Remplacer votre clé de compte ?',
            description: (
                <>
                    <p>
                        Ce qui a été chiffré pour l’ancienne clé ne s’ouvrira pas avec la nouvelle. Dans vos espaces
                        partagés, les contenus chiffrés de bout en bout vous restent fermés jusqu’à ce qu’un membre qui
                        en détient la clé confirme la vôtre et vous la retransmette.
                    </p>
                    <p>Si vous étiez le seul à détenir la clé d’un contenu, ce contenu est perdu.</p>
                </>
            ),
            confirmLabel: 'Remplacer la clé',
            onConfirm: replace
        });

    const key = <Term id='accountKey'>clé de compte</Term>;
    return (
        <>
            <Row
                sub
                icon='shield'
                tone={identity ? 'accent' : ring ? 'warning' : undefined}
                label='Clé de votre compte'
                error={error}
                hint={
                    identity ? (
                        <>
                            L’empreinte de votre {key}. Les membres de vos espaces partagés la voient sous votre nom :
                            elle doit être la même chez eux qu’ici.
                        </>
                    ) : unreadable ? (
                        <>
                            Votre mot de passe n’ouvre plus votre {key}. Remplacez-la par une neuve : les membres de vos
                            espaces partagés verront qu’elle a changé.
                        </>
                    ) : ring ? (
                        <>Cet onglet n’a pas pu lire votre {key}.</>
                    ) : (
                        <>L’empreinte de votre {key} s’affiche une fois votre mot de passe saisi.</>
                    )
                }
            >
                {identity ? (
                    <>
                        <code className={styles.fingerprint}>{identity.fingerprint}</code>
                        <CopyButton value={identity.fingerprint} label='Copier l’empreinte' />
                    </>
                ) : unreadable ? (
                    <Button variant='secondary' onClick={askReplace} disabled={busy}>
                        Remplacer la clé
                    </Button>
                ) : (
                    <Button variant='secondary' onClick={read} disabled={busy}>
                        {ring ? 'Réessayer' : 'Afficher'}
                    </Button>
                )}
            </Row>
            <ConfirmDialog request={confirm} onClose={() => setConfirm(null)} busy={busy} />
        </>
    );
}

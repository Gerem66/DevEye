import { useState, useSyncExternalStore } from 'react';
import { keyStanding } from '@deveye/types/crypto';

import { errorNote } from '@/api/useResource';
import Button from '@/Components/Button';
import ErrorNote, { type ErrorNoteInput } from '@/Components/ErrorNote';
import Term from '@/Components/Term';
import { keyBook } from '@/keys/ciphers';
import type { KeyBook } from '@/keys/pins';
import type { MemberKey } from './memberKeys';
import styles from './style.module.css';

interface Props {
    userId: number;
    username: string;
    memberKey: MemberKey;
    /** La clé de qui regarde : son empreinte seule, il n'a rien à comparer avec lui-même. */
    own?: boolean;
    /** Ne rien rendre tant que la clé n'a pas changé : là où l'empreinte se lit déjà ailleurs. */
    quiet?: boolean;
    className?: string;
    book?: Pick<KeyBook, 'pins' | 'confirm' | 'subscribe'>;
}

/**
 * La clé de compte d'un membre telle qu'on la compare : son empreinte, ce que
 * ce compte en retient, et le geste qui dit « j'ai comparé avec lui ». Une clé
 * qui n'est plus celle que le compte connaissait ne reçoit rien de lui avant
 * ce geste. Ce que le compte retient ne se lit qu'une fois son mot de passe
 * donné : d'ici là, l'empreinte seule.
 */
export default function MemberKeyTrust({
    userId,
    username,
    memberKey,
    own = false,
    quiet = false,
    className,
    book = keyBook
}: Props) {
    const pins = useSyncExternalStore(book.subscribe, book.pins);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<ErrorNoteInput | null>(null);
    const standing = pins && !own ? keyStanding(pins, userId, memberKey.publicKey) : null;
    if (quiet && standing !== 'changed') return null;

    const confirm = (): void => {
        setBusy(true);
        setError(null);
        book.confirm(userId, memberKey.publicKey)
            .catch((e: unknown) => {
                // L'invite du mot de passe refermée n'est pas une panne.
                if ((e as { code?: unknown } | null)?.code === 'locked') return;
                setError(errorNote(e, 'La clé n’a pas pu être confirmée.'));
            })
            .finally(() => setBusy(false));
    };

    return (
        <div className={className ? `${styles.root} ${className}` : styles.root} data-standing={standing ?? 'unread'}>
            <span className={styles.key}>
                <Term id='accountKey'>Clé de compte</Term>
                <code className={styles.fingerprint}>{memberKey.fingerprint}</code>
                {(standing === 'known' || standing === 'unknown') && (
                    <button type='button' className={styles.compare} onClick={confirm} disabled={busy}>
                        J’ai comparé avec {username}
                    </button>
                )}
                {standing === 'verified' && (
                    <span className={styles.state}>
                        <span className='icon icon-check-circle' />
                        Comparée avec {username}
                    </span>
                )}
            </span>
            {standing === 'changed' && (
                <>
                    <p className={styles.warning} role='alert'>
                        <strong>Clé changée.</strong> La clé de compte de {username} n’est plus celle que vous
                        connaissiez. C’est normal si cette personne a désactivé puis réactivé le chiffrement par mot de
                        passe, ou remplacé sa clé de compte. Sinon, quelqu’un cherche peut-être à se faire passer pour
                        elle : vérifiez avec elle avant de lui redonner l’accès.
                    </p>
                    <Button variant='secondary' onClick={confirm} disabled={busy}>
                        J’ai vérifié avec {username}
                    </Button>
                </>
            )}
            <ErrorNote note={error} />
        </div>
    );
}

import type { FeatureManifest } from '@deveye/types/sdk';

import Term from '@/Components/Term';
import { useKeyLook } from '@/keys/useClientKey';
import { useSecrecy } from '@/stores/secrecy';
import { useActiveWorkspace } from '@/stores/workspace';

interface Props {
    manifest: Pick<FeatureManifest, 'id'>;
    /** Ce que la clé protège, avec son démonstratif : « ce coffre ». */
    what: string;
    scope?: 'workspace' | 'account';
    className?: string;
}

/**
 * Qui peut lire ce que le navigateur chiffre ici, en une phrase : la même
 * partout, pour qu'aucun écran n'en promette plus que la clé ne tient. Rien
 * tant que la réponse n'est pas connue. Sans style propre : elle prend la
 * classe qu'on lui donne.
 */
export default function ClientProtectionNote({ manifest, what, scope = 'workspace', className }: Props) {
    const { look } = useKeyLook(manifest.id, scope);
    const shared = useActiveWorkspace()?.kind === 'shared' && scope === 'workspace';
    const { enabled } = useSecrecy();
    const status = look?.status;
    if (status?.state !== 'ready') return null;

    if (status.protection === 'endToEnd') {
        return (
            <p className={className}>
                <Term id='endToEnd'>Chiffré de bout en bout</Term> : seuls les membres qui détiennent la clé de {what}{' '}
                peuvent en lire le contenu, pas le serveur.
            </p>
        );
    }
    if (status.protection === 'zeroKnowledge') {
        return (
            <p className={className}>
                <Term id='browserEncryption'>Chiffré dans votre navigateur</Term> : le serveur ne peut pas lire le
                contenu de {what}.
            </p>
        );
    }
    return (
        <p className={className}>
            {shared
                ? status.rotating
                    ? `Le contenu de ${what} finit de passer sous la clé de ses membres : d’ici là, le serveur garde de quoi en lire une partie.`
                    : `Les membres de cet espace partagé accèdent au contenu de ${what}, et le serveur garde de quoi le lire.`
                : !enabled
                  ? `Le chiffrement par mot de passe n’est pas activé (Sécurité) : le serveur garde de quoi lire le contenu de ${what}.`
                  : `Le contenu de ${what} finit de passer sous la clé de ce navigateur : d’ici là, le serveur garde de quoi en lire une partie.`}
        </p>
    );
}

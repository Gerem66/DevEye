import { featureDescriptor } from '@deveye/types';

import { passwordCommands } from './contracts/commands';
import type { FeatureManifest } from '@deveye/types/sdk';

/**
 * Le descriptif (intitulé, icône, `shareTier: 'never'`) vient du registre
 * publié ; le manifest n'ajoute que ce que le registre ne porte pas. Son seul
 * onglet de réglages, Chiffrement, est celui que la coquille pose dans un
 * espace partagé pour `clientTier.memberKeys`.
 */
const descriptor = featureDescriptor('password');

export const manifest = {
    ...descriptor,
    category: 'security',
    /**
     * Le compte de la carte d'accueil (métadonnées claires, jamais verrouillé) et
     * la liste masquée de l'écran, ravivés par le sujet `password`.
     */
    resources: ['password.count', 'password.list'],
    // Dans un espace partagé, le coffre peut passer sous une clé que seuls ses membres détiennent.
    clientTier: { memberKeys: true, renewalAdvice: 'changez les mots de passe qui comptent' },
    commands: passwordCommands
} satisfies FeatureManifest;

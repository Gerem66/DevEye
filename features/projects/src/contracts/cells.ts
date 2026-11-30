import { sealedCellSchema } from '@deveye/types';

/**
 * Les cellules d'un projet confidentiel. Tout ce qu'un projet ouvert chiffre
 * sous la clé de son espace (son profil, ses colonnes, ses cartes, ses jalons,
 * ses messages, son histoire) y devient une cellule que le navigateur scelle
 * et rouvre : le serveur la range sans la lire.
 */

/** Le nom de chaque cellule : ce que le client passe à `cipher.seal` et `cipher.open`. */
export const PROJECT_CELL = {
    project: 'project',
    column: 'column',
    card: 'card',
    milestone: 'milestone',
    message: 'message',
    event: 'event'
} as const;

/** Le profil d'un projet, vignette comprise. */
export const sealedProjectSchema = sealedCellSchema.max(600_000);
/** Une carte, avec sa description et ses sous-tâches. */
export const sealedCardSchema = sealedCellSchema.max(200_000);
/** Une colonne, un jalon, un message ou un événement. */
export const sealedLineSchema = sealedCellSchema.max(70_000);

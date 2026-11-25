import { ARGON2_LIGHT, ARGON2_STANDARD, type Argon2Params } from '@deveye/types/crypto';

/**
 * Ce que le serveur (node-argon2) tire d'un mot de passe et d'un sel fixés,
 * sous chacun des deux profils. Le banc de la page de débogage y confronte ce
 * que ce navigateur calcule : une clé dérivée ici doit être celle que le
 * serveur dériverait.
 */
export const ARGON2_PASSWORD = 'correct horse battery staple';
export const ARGON2_SALT_HEX = '000102030405060708090a0b0c0d0e0f';

export const ARGON2_VECTORS: readonly { id: 'standard' | 'light'; params: Argon2Params; hashHex: string }[] = [
    {
        id: 'standard',
        params: ARGON2_STANDARD,
        hashHex: '0d1a3c6523c8f06e4e0af9c515aa5b5448cfebd6838f2d52c3d8b6ef8ddc3c2e'
    },
    {
        id: 'light',
        params: ARGON2_LIGHT,
        hashHex: 'fdca024fae17b143175e4e725b9341fbbd176aaf77d79d78c44d28007d7b11a7'
    }
];

import { pickProvider, type CryptoProvider } from '@deveye/types/crypto';

let picked: Promise<CryptoProvider> | null = null;

/**
 * Les fonctions de chiffrement de cette page, choisies une fois : celles du
 * navigateur, ou leur repli en JavaScript pur quand la page est servie en http
 * et que le navigateur retient les siennes.
 */
export const cryptoProvider = (): Promise<CryptoProvider> => (picked ??= pickProvider());

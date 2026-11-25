import type { Argon2id } from '@deveye/types/crypto';

import Argon2Worker from './argon2.worker?worker';
import type { Argon2Reply, Argon2Request } from './argon2.worker';

/**
 * Argon2id hors du fil de l'écran : 64 Mio et trois passes figeraient la page
 * le temps du calcul. Le worker ne sert qu'à un calcul et meurt avec lui : la
 * mémoire qu'il a remplie et le mot de passe qu'il a reçu partent ensemble.
 */
export const argon2id: Argon2id = (password, salt, params) =>
    new Promise((resolve, reject) => {
        const worker = new Argon2Worker();
        const end = (): void => worker.terminate();
        worker.addEventListener('message', (event: MessageEvent<Argon2Reply>) => {
            end();
            if ('hash' in event.data) resolve(event.data.hash);
            else reject(new Error(event.data.error));
        });
        worker.addEventListener('error', (event) => {
            end();
            reject(new Error(event.message || 'Le calcul de la clé n’a pas pu démarrer.'));
        });
        const request: Argon2Request = { password, salt, params };
        worker.postMessage(request);
    });

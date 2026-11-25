import type { Argon2Params } from '@deveye/types/crypto';

import { argon2idHere } from './argon2Core';

export interface Argon2Request {
    password: string;
    salt: Uint8Array<ArrayBuffer>;
    params: Argon2Params;
}

export type Argon2Reply = { hash: Uint8Array<ArrayBuffer> } | { error: string };

/** Le worker vu de l'intérieur ; les types du DOM ne connaissent que la fenêtre. */
const scope = self as unknown as {
    postMessage(message: Argon2Reply, transfer?: Transferable[]): void;
    addEventListener(type: 'message', listener: (event: MessageEvent<Argon2Request>) => void): void;
};

scope.addEventListener('message', (event) => {
    const { password, salt, params } = event.data;
    void argon2idHere(password, salt, params)
        .then((hash) => scope.postMessage({ hash }, [hash.buffer]))
        .catch((e: unknown) => scope.postMessage({ error: e instanceof Error ? e.message : String(e) }));
});

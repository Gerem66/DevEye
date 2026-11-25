import type { Argon2id } from '@deveye/types/crypto';
import { argon2id } from 'hash-wasm';

/** Argon2id dans le fil qui l'appelle. Dans l'app, ce fil est celui du worker : voir `argon2.ts`. */
export const argon2idHere: Argon2id = async (password, salt, params) =>
    new Uint8Array(
        await argon2id({
            password,
            salt,
            parallelism: params.parallelism,
            iterations: params.iterations,
            memorySize: params.memoryKiB,
            hashLength: params.hashLength,
            outputType: 'binary'
        })
    );

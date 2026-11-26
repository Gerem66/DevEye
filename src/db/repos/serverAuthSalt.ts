import type { Queryable } from '../pool';

/** Le sel de connexion de l'instance (`auth/authKey.ts`) : une seule ligne, que sa migration a tirée. */
export interface ServerAuthSaltRepo {
    get(): Promise<Buffer | null>;
}

export function serverAuthSaltRepo(pool: Queryable): ServerAuthSaltRepo {
    return {
        async get() {
            const r = await pool.query<{ salt: Buffer }>('SELECT salt FROM server_auth_salt WHERE id = 1', []);
            return r.rows[0]?.salt ?? null;
        }
    };
}

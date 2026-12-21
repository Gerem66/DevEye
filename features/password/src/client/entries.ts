import type { ClientCipher } from '@deveye/types/sdk/client';

import { ENTRY_CELL, passwordPayloadSchema, type PasswordEntry, type PasswordPayload } from '../contracts/domain';

/**
 * Les entrées telles que l'écran les tient. Le navigateur ouvre chaque cellule
 * pour la lister, ne garde que ce qui s'affiche, et rouvre la cellule au geste
 * qui demande le mot de passe (afficher, copier, modifier).
 */

/** Une entrée listée : tout sauf son mot de passe. `hasPassword` distingue un mot de passe masqué d'un mot de passe vide. */
export type MaskedEntry = Omit<PasswordEntry, 'password'> & { password: ''; hasPassword: boolean };

export type RowPassword = PasswordEntry | MaskedEntry;

type Opener = Pick<ClientCipher, 'tryOpen'>;
type VaultOpener = Pick<ClientCipher, 'tryOpen' | 'isLost'>;
type Sealer = Pick<ClientCipher, 'seal'>;

export const maskEntry = (entry: PasswordEntry): MaskedEntry => ({
    ...entry,
    password: '',
    hasPassword: entry.password !== ''
});

/** Une cellule ouverte et relue ; `null` quand ce navigateur ne l'ouvre pas, ou qu'elle ne porte pas une entrée. */
export async function openEntry(cipher: Opener, id: number, sealed: string): Promise<PasswordEntry | null> {
    const plain = await cipher.tryOpen(sealed, ENTRY_CELL);
    if (plain === null) return null;
    let parsed: unknown;
    try {
        parsed = JSON.parse(plain);
    } catch {
        return null;
    }
    const payload = passwordPayloadSchema.safeParse(parsed);
    return payload.success ? { id, ...payload.data } : null;
}

export async function sealEntry(cipher: Sealer, payload: PasswordPayload): Promise<string> {
    return cipher.seal(JSON.stringify(passwordPayloadSchema.parse(payload)), ENTRY_CELL);
}

export interface OpenedVault {
    entries: MaskedEntry[];
    /** La cellule de chaque entrée listée, par son rang : ce qu'un geste rouvre. */
    sealed: Map<number, string>;
    /** Les entrées scellées sous une clé abandonnée : plus personne ne les ouvrira, elles ne peuvent qu'être retirées. */
    lost: number[];
    /** Les autres entrées que ce navigateur n'ouvre pas. */
    unreadable: number;
    /** Les entrées qui n'ont pas encore rejoint l'étage navigateur. */
    waiting: number;
}

/** Ouvre la liste que le serveur rend. Une entrée qui ne s'ouvre pas est comptée, jamais montrée. */
export async function openVault(
    cipher: VaultOpener,
    rows: readonly { id: number; sealed: string | null }[]
): Promise<OpenedVault> {
    const vault: OpenedVault = { entries: [], sealed: new Map(), lost: [], unreadable: 0, waiting: 0 };
    for (const row of rows) {
        if (row.sealed === null) {
            vault.waiting += 1;
            continue;
        }
        const entry = await openEntry(cipher, row.id, row.sealed);
        if (!entry) {
            if (cipher.isLost(row.sealed)) vault.lost.push(row.id);
            else vault.unreadable += 1;
            continue;
        }
        vault.entries.push(maskEntry(entry));
        vault.sealed.set(row.id, row.sealed);
    }
    return vault;
}

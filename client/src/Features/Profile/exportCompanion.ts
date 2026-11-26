import type { CommandInput, CommandOutput } from '@deveye/types';
import { cellCipher, type CellCipher, type CellKeys, type CryptoProvider } from '@deveye/types/crypto';

/**
 * Le fichier compagnon d'un export : ce que l'archive du serveur a laissé vide
 * parce que seul ce navigateur sait l'ouvrir. Il est écrit ici, en clair, et le
 * serveur ne le voit jamais.
 */

/** Ce qu'il faut de la socket du compte pour l'écrire. */
export interface CompanionConnection {
    send<N extends 'clientKeys.export'>(command: N, input: CommandInput<N>): Promise<CommandOutput<N>>;
}

export interface ExportCompanion {
    format: 'deveye-account-export-companion/1';
    generatedAt: string;
    /** Pour qui ouvre le fichier sans rien savoir de DevEye. */
    aLire: string;
    /** Par chemin du fichier de l'archive que ces lignes complètent : la clé de chaque ligne, et ses valeurs ouvertes. */
    fichiers: Record<string, Record<string, unknown>[]>;
    /** Les valeurs que ce navigateur n'a pas su ouvrir : leur clé s'est perdue avec un mot de passe oublié. */
    illisibles: number;
}

const NOTE =
    'Ce fichier complète l’archive téléchargée en même temps que lui. Il contient, en clair, ce que le serveur ne sait pas lire parce que votre navigateur le chiffre : le serveur ne l’a jamais vu. Chaque entrée de « fichiers » porte le chemin d’un fichier de l’archive, et les lignes de ce fichier dont une valeur y est restée vide. Gardez-le en lieu sûr, et supprimez-le quand vous n’en avez plus besoin.';

/** Le nom d'une colonne tel que l'archive l'écrit : sans le suffixe d'une colonne chiffrée. */
const written = (column: string): string => (column.endsWith('_enc') ? column.slice(0, -4) : column);

function valueOf(plain: string, json: boolean): unknown {
    if (!json) return plain;
    try {
        return JSON.parse(plain);
    } catch {
        return plain;
    }
}

/**
 * Ouvre, avec les clés du compte, tout ce que son espace personnel garde hors
 * de portée du serveur. `null` quand il n'y a rien : pas de second fichier, et
 * les clés ne sont même pas demandées.
 */
export async function buildExportCompanion(
    provider: CryptoProvider,
    conn: CompanionConnection,
    keysOf: () => Promise<CellKeys>,
    now: Date = new Date()
): Promise<ExportCompanion | null> {
    let keys: CellKeys | null = null;
    const ciphers = new Map<string, CellCipher>();
    const cipherOf = async (feature: string): Promise<CellCipher> => {
        let cipher = ciphers.get(feature);
        if (!cipher) {
            keys ??= await keysOf();
            cipher = cellCipher(provider, feature, keys);
            ciphers.set(feature, cipher);
        }
        return cipher;
    };
    const rows = new Map<string, Record<string, unknown>>();
    const files: Record<string, Record<string, unknown>[]> = {};
    let cells = 0;
    let unreadable = 0;
    let after: string | undefined;
    do {
        const page = await conn.send('clientKeys.export', after === undefined ? {} : { after });
        for (const cell of page.cells) {
            cells += 1;
            const plain = await (await cipherOf(cell.feature)).tryOpen(cell.sealed, cell.label);
            if (plain === null) {
                unreadable += 1;
                continue;
            }
            const id = `${cell.path}\n${JSON.stringify(cell.key)}`;
            let row = rows.get(id);
            if (!row) {
                row = { ...cell.key };
                rows.set(id, row);
                (files[cell.path] ??= []).push(row);
            }
            row[written(cell.column)] = valueOf(plain, cell.json);
        }
        after = page.next ?? undefined;
    } while (after !== undefined);
    if (cells === 0) return null;
    return {
        format: 'deveye-account-export-companion/1',
        generatedAt: now.toISOString(),
        aLire: NOTE,
        fichiers: files,
        illisibles: unreadable
    };
}

/** Le nom du fichier compagnon : celui de l'archive du jour, qu'il suit dans un dossier trié. */
export const companionFileName = (username: string, now: Date = new Date()): string =>
    `deveye-${username}-${now.toISOString().slice(0, 10)}-navigateur.json`;

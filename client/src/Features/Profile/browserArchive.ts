import type { CommandInput, CommandOutput } from '@deveye/types';
import { cellCipher, type CellCipher, type CryptoProvider } from '@deveye/types/crypto';
import { NameBook, safeSegment } from '@deveye/types/sdk';
import type { ClientAccountExportContext, ClientExportWorkspace, FeatureClient } from '@deveye/types/sdk/client';

import { openFeatureKeys } from '@/keys/memberKeys';

import { buildExportCompanion, type CompanionKeys } from './exportCompanion';
import { BrowserZip } from './zip';

/**
 * L'archive qu'un export fait écrire à ce navigateur, à côté de celle du
 * serveur : ce que le serveur ne sait pas lire. Les valeurs qu'il a laissées
 * vides vont dans `navigateur.json`, et les fichiers que le client d'un module
 * écrit vont dans les dossiers que l'archive du serveur donne à ce module :
 * décompressées au même endroit, les deux n'en font qu'une. Le serveur ne voit
 * rien de celle-ci.
 */

type Asked = 'clientKeys.export' | 'memberKeys.export' | 'memberKeys.mine' | 'secrecy.unlock' | 'secrecy.lock';

/** Ce qu'il faut de la socket du compte pour l'écrire. */
export interface ArchiveConnection {
    send<N extends Asked>(
        command: N,
        input: CommandInput<N>,
        opts?: { workspaceId?: number }
    ): Promise<CommandOutput<N>>;
}

export interface Reopening {
    /** Ce que le client d'un module reçoit pour ses commandes. */
    unlocked: ClientAccountExportContext['unlocked'];
    /** Reverrouille la session si c'est l'export qui l'a rouverte. */
    relock(): Promise<void>;
}

/**
 * Une session verrouillée se rouvre par la clé que le mot de passe vient de
 * donner, sans le redemander, et se referme à la fin : l'export la rend comme
 * il l'a trouvée. `null` pour un compte sans chiffrement par mot de passe, à
 * qui rien ne répond `locked`.
 */
export function reopening(conn: ArchiveConnection, sessionKey: string | null): Reopening {
    let reopened = false;
    return {
        unlocked: async (run) => {
            try {
                return await run();
            } catch (e) {
                if (sessionKey === null || (e as { code?: unknown } | null)?.code !== 'locked') throw e;
                await conn.send('secrecy.unlock', { sessionKey });
                reopened = true;
                return run();
            }
        },
        relock: async () => {
            if (!reopened) return;
            reopened = false;
            // Un refus laisse la session ouverte jusqu'à son délai : l'archive, elle, est écrite.
            await conn.send('secrecy.lock', {}).catch(() => undefined);
        }
    };
}

export interface ArchiveWorkspace {
    id: number;
    kind: 'personal' | 'shared';
    /** Son dossier dans l'archive du serveur. */
    folder: string;
}

export interface ArchiveModule {
    id: string;
    label: string;
    run: NonNullable<FeatureClient['accountExport']>;
}

export interface BrowserArchiveInput {
    provider: CryptoProvider;
    conn: ArchiveConnection;
    /** Les clés du compte : demandées une fois, et seulement s'il y a quelque chose à ouvrir. */
    keysOf: () => Promise<CompanionKeys>;
    /** Le serveur a laissé des valeurs vides : le compte est chiffré par mot de passe. */
    cells: boolean;
    workspaces: readonly ArchiveWorkspace[];
    modules: readonly ArchiveModule[];
    /** Les parties que le titulaire a laissées de côté, `<featureId>.<clé>`. */
    leaveOut: readonly string[];
    /** La clé que le mot de passe vient de donner, `null` pour un compte sans chiffrement par mot de passe. */
    sessionKey: string | null;
    now?: Date;
}

export interface BrowserArchive {
    /** `null` quand rien n'était à écrire, ou que rien n'a pu l'être. */
    blob: Blob | null;
    /** Ce qui manque à l'archive, une phrase par fonctionnalité. */
    failed: string[];
}

const encoder = new TextEncoder();

type Opener = Awaited<ReturnType<ClientExportWorkspace['opener']>>;

/** Un export ouvre et ne scelle rien : le chiffre ne sort pas entier. */
const opening = ({ open, tryOpen }: CellCipher): Opener => ({ open, tryOpen });

function readme(now: Date, companion: boolean, files: number, failed: readonly string[]): string {
    return [
        `Seconde archive de l’export de votre compte, écrite par votre navigateur le ${now.toLocaleString('fr-FR')}.`,
        '',
        'ATTENTION : elle contient, en clair, ce que le serveur ne sait pas lire parce que votre navigateur le chiffre. Le serveur ne l’a jamais vue. Gardez-la en lieu sûr, et supprimez-la quand vous n’en avez plus besoin.',
        '',
        'Contenu',
        ...(companion
            ? [
                  '- navigateur.json : les valeurs restées vides dans l’archive du serveur, rangées sous le chemin du fichier qu’elles complètent.'
              ]
            : []),
        ...(files > 0
            ? [
                  '- Espaces/<nom>/<fonctionnalité>/ : les fichiers que le serveur n’a pas pu écrire, dans les mêmes dossiers que les siens.'
              ]
            : []),
        '',
        'Décompressez-la au même endroit que l’archive du serveur : les deux n’en font qu’une.',
        ...(failed.length > 0 ? ['', 'Ce qui manque', ...failed.map((line) => `- ${line}`)] : []),
        ''
    ].join('\n');
}

export async function buildBrowserArchive(input: BrowserArchiveInput): Promise<BrowserArchive> {
    const { provider, conn } = input;
    const now = input.now ?? new Date();
    const zip = new BrowserZip();
    const names = new NameBook();
    let ring: Promise<CompanionKeys> | null = null;
    const keys = (): Promise<CompanionKeys> => (ring ??= input.keysOf());

    const companion = input.cells ? await buildExportCompanion(provider, conn, keys, now) : null;
    if (companion) await zip.add('navigateur.json', encoder.encode(`${JSON.stringify(companion, null, 2)}\n`));

    const openers = new Map<string, Promise<Opener>>();
    const open = async (workspace: ArchiveWorkspace, feature: string): Promise<Opener> => {
        const held = await keys();
        if (workspace.kind === 'personal') return opening(cellCipher(provider, feature, held));
        // Dans un espace partagé, ce navigateur n'ouvre que la clé d'une fonctionnalité scellée de bout en bout.
        const mine = await conn.send('memberKeys.mine', {}, { workspaceId: workspace.id });
        const entry = mine.features.find((f) => f.feature === feature);
        if (!entry) return null;
        const opened = await openFeatureKeys(provider, held, held.userId, workspace.id, entry);
        if (opened.size === 0) return null;
        return opening(cellCipher(provider, feature, { current: Math.max(...opened.keys()), keys: opened }));
    };

    const failed: string[] = [];
    const before = zip.count;
    const session = reopening(conn, input.sessionKey);
    for (const mod of input.modules) {
        const root = safeSegment(mod.label);
        try {
            await mod.run({
                workspaces: input.workspaces.map((workspace) => ({
                    id: workspace.id,
                    kind: workspace.kind,
                    opener: () => {
                        const id = `${workspace.id}:${mod.id}`;
                        let opener = openers.get(id);
                        if (!opener) {
                            opener = open(workspace, mod.id);
                            openers.set(id, opener);
                        }
                        return opener;
                    },
                    file: (path, bytes, opts) =>
                        zip.add(names.take(`${workspace.folder}/${root}/${path}`), bytes, {
                            mtime: opts?.mtime === undefined ? now : new Date(opts.mtime * 1000)
                        })
                })),
                includes: (key) => !input.leaveOut.includes(`${mod.id}.${key}`),
                unlocked: session.unlocked
            });
        } catch (e) {
            failed.push(`${mod.label} : ${e instanceof Error && e.message ? e.message : 'export interrompu'}`);
        }
    }
    await session.relock();
    if (zip.count === 0) return { blob: null, failed };
    await zip.add(
        'LISEZMOI-navigateur.txt',
        encoder.encode(readme(now, companion !== null, zip.count - before, failed))
    );
    return { blob: zip.finish(), failed };
}

/** Le nom de l'archive du navigateur : celui de l'archive du jour, qu'elle suit dans un dossier trié. */
export const browserArchiveName = (username: string, now: Date = new Date()): string =>
    `deveye-${username}-${now.toISOString().slice(0, 10)}-navigateur.zip`;

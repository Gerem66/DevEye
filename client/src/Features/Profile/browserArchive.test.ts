import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CommandOutput } from '@deveye/types';
import { cellCipher, newMemberKey, toBase64Url, type AesKey } from '@deveye/types/crypto';

import { cryptoProvider } from '@/crypto/provider';
import {
    browserArchiveName,
    buildBrowserArchive,
    reopening,
    type ArchiveConnection,
    type ArchiveModule,
    type ArchiveWorkspace
} from './browserArchive';
import type { CompanionKeys } from './exportCompanion';

const provider = await cryptoProvider();
const key: AesKey = await provider.importAesKey(provider.randomBytes(32));
const USER = 7;
const pair = await provider.x25519KeyPair();
const keys: CompanionKeys = {
    userId: USER,
    current: 2,
    keys: new Map([[2, key]]),
    identity: {
        publicKey: toBase64Url(pair.publicKey),
        fingerprint: '',
        open: async () => ({ publicKey: pair.publicKey.slice(), privateKey: pair.privateKey.slice() })
    }
};

const NOW = new Date('2026-11-26T10:00:00Z');
const HOME: ArchiveWorkspace = { id: 1, kind: 'personal', folder: 'Espaces/Perso' };
const TEAM: ArchiveWorkspace = { id: 4, kind: 'shared', folder: 'Espaces/Équipe (2)' };

type Cell = CommandOutput<'clientKeys.export'>['cells'][number];
type Mine = CommandOutput<'memberKeys.mine'>;

/** Le serveur de papier : les cellules qu'il a laissées vides, et ce que chaque espace partagé scelle. */
function server(cells: Cell[] = [], sealedIn: Record<number, Mine['features']> = {}) {
    const asked: string[] = [];
    const send = async (command: string, input: { sessionKey?: string }, opts?: { workspaceId?: number }) => {
        asked.push(opts?.workspaceId === undefined ? command : `${command}@${opts.workspaceId}`);
        if (command === 'clientKeys.export') return { cells, next: null };
        if (command === 'memberKeys.export') return { sealed: null, cells: [], next: null };
        if (command === 'memberKeys.mine') {
            return { userId: USER, identity: true, features: sealedIn[opts?.workspaceId ?? 0] ?? [] };
        }
        if (command === 'secrecy.unlock') asked.push(String(input.sessionKey));
        return {};
    };
    return { conn: { send } as unknown as ArchiveConnection, asked };
}

const text = (s: string): Uint8Array => new TextEncoder().encode(s);

/** Les entrées d'une archive, par son répertoire central. */
async function entries(blob: Blob | null): Promise<Record<string, string>> {
    assert.ok(blob);
    const all = new Uint8Array(await blob.arrayBuffer());
    const view = new DataView(all.buffer);
    const end = all.length - 22;
    let at = view.getUint32(end + 16, true);
    const out: Record<string, string> = {};
    for (let i = view.getUint16(end + 10, true); i > 0; i -= 1) {
        const [size, nameLength, local] = [
            view.getUint32(at + 24, true),
            view.getUint16(at + 28, true),
            view.getUint32(at + 42, true)
        ];
        const start = local + 30 + nameLength;
        out[new TextDecoder().decode(all.subarray(at + 46, at + 46 + nameLength))] = new TextDecoder().decode(
            all.subarray(start, start + size)
        );
        at += 46 + nameLength;
    }
    return out;
}

const boards = (run: ArchiveModule['run']): ArchiveModule => ({ id: 'whiteboard', label: 'Tableau blanc', run });
const base = { provider, keysOf: async () => keys, leaveOut: [], sessionKey: null, now: NOW };

describe('l’archive que le navigateur écrit à côté de celle du serveur', () => {
    it('range les valeurs dans navigateur.json et les fichiers d’un module dans ses dossiers de l’archive du serveur', async () => {
        const vault = cellCipher(provider, 'password', keys);
        const { conn } = server([
            {
                path: 'Espaces/Perso/Mots de passe/mots-de-passe.json',
                key: { id: 4 },
                column: 'content',
                json: false,
                feature: 'password',
                label: 'entry',
                sealed: await vault.seal('s3cret', 'entry')
            }
        ]);
        const archive = await buildBrowserArchive({
            ...base,
            conn,
            cells: true,
            workspaces: [HOME, TEAM],
            modules: [
                boards(async (ctx) => {
                    await ctx.workspaces[0].file('Plan (7).excalidraw', text('{"perso":1}'), { mtime: 1_700_000_000 });
                    await ctx.workspaces[1].file(
                        'Rétro (9).excalidraw',
                        (async function* () {
                            yield text('{"équipe":');
                            yield text('1}');
                        })()
                    );
                })
            ]
        });

        assert.deepEqual(archive.failed, []);
        const files = await entries(archive.blob);
        assert.deepEqual(Object.keys(files), [
            'navigateur.json',
            'Espaces/Perso/Tableau blanc/Plan (7).excalidraw',
            'Espaces/Équipe (2)/Tableau blanc/Rétro (9).excalidraw',
            'LISEZMOI-navigateur.txt'
        ]);
        assert.deepEqual(JSON.parse(files['navigateur.json']).fichiers, {
            'Espaces/Perso/Mots de passe/mots-de-passe.json': [{ id: 4, content: 's3cret' }]
        });
        assert.equal(files['Espaces/Perso/Tableau blanc/Plan (7).excalidraw'], '{"perso":1}');
        assert.equal(files['Espaces/Équipe (2)/Tableau blanc/Rétro (9).excalidraw'], '{"équipe":1}');
        assert.match(files['LISEZMOI-navigateur.txt'], /navigateur\.json/);
        assert.match(files['LISEZMOI-navigateur.txt'], /Espaces\/<nom>\/<fonctionnalité>\//);
        assert.doesNotMatch(files['LISEZMOI-navigateur.txt'], /Ce qui manque/);
    });

    it('n’écrit rien, et ne demande aucune clé, quand rien n’attendait ce navigateur', async () => {
        const { conn } = server();
        const archive = await buildBrowserArchive({
            ...base,
            conn,
            keysOf: () => Promise.reject(new Error('clés demandées')),
            cells: true,
            workspaces: [HOME],
            modules: [boards(async () => undefined)]
        });
        assert.deepEqual(archive, { blob: null, failed: [] });
    });

    it('garde ce qu’un module a écrit avant d’échouer, et dit ce qui manque', async () => {
        const { conn, asked } = server();
        const archive = await buildBrowserArchive({
            ...base,
            conn,
            cells: false,
            workspaces: [HOME],
            modules: [
                boards(async (ctx) => {
                    await ctx.workspaces[0].file('Plan (7).excalidraw', text('{}'));
                    throw new Error('2 tableau(x) non écrits');
                }),
                {
                    id: 'notes',
                    label: 'Notes',
                    run: async (ctx) => ctx.workspaces[0].file('carnet.md', text('# Carnet'))
                }
            ]
        });
        assert.deepEqual(archive.failed, ['Tableau blanc : 2 tableau(x) non écrits']);
        const files = await entries(archive.blob);
        assert.deepEqual(Object.keys(files), [
            'Espaces/Perso/Tableau blanc/Plan (7).excalidraw',
            'Espaces/Perso/Notes/carnet.md',
            'LISEZMOI-navigateur.txt'
        ]);
        assert.match(files['LISEZMOI-navigateur.txt'], /Ce qui manque\n- Tableau blanc : 2 tableau\(x\) non écrits/);
        assert.doesNotMatch(files['LISEZMOI-navigateur.txt'], /navigateur\.json/);
        // Un compte sans chiffrement par mot de passe : le serveur a ouvert ses cellules lui-même.
        assert.deepEqual(asked, []);
    });

    it('ne rend pas d’archive quand tout ce qu’il y avait à écrire a échoué', async () => {
        const archive = await buildBrowserArchive({
            ...base,
            conn: server().conn,
            cells: false,
            workspaces: [HOME],
            modules: [
                boards(async () => {
                    throw new Error('1 espace(s) non lus');
                })
            ]
        });
        assert.deepEqual(archive, { blob: null, failed: ['Tableau blanc : 1 espace(s) non lus'] });
    });

    it('tient un module dans son dossier, et départage deux fichiers du même nom', async () => {
        const archive = await buildBrowserArchive({
            ...base,
            conn: server().conn,
            cells: false,
            workspaces: [HOME],
            modules: [
                boards(async (ctx) => {
                    await ctx.workspaces[0].file('../../Compte/compte.json', text('1'));
                    await ctx.workspaces[0].file('Plan.excalidraw', text('2'));
                    await ctx.workspaces[0].file('plan.excalidraw', text('3'));
                })
            ]
        });
        assert.deepEqual(Object.keys(await entries(archive.blob)).slice(0, 3), [
            'Espaces/Perso/Tableau blanc/_/_/Compte/compte.json',
            'Espaces/Perso/Tableau blanc/Plan.excalidraw',
            'Espaces/Perso/Tableau blanc/plan (2).excalidraw'
        ]);
    });

    it('remet à un module de quoi ouvrir ses cellules dans chaque espace, jamais de quoi sceller', async () => {
        const self = { userId: USER, publicKey: pair.publicKey, privateKey: pair.privateKey };
        const made = await newMemberKey(provider, { workspaceId: TEAM.id, feature: 'whiteboard', kid: 3 }, self);
        const shared = cellCipher(provider, 'whiteboard', { current: 3, keys: new Map([[3, made.key]]) });
        const sealedFeature = {
            feature: 'whiteboard',
            current: 3,
            copies: [
                {
                    kid: 3,
                    state: 'current' as const,
                    sealed: made.sealed,
                    senderKey: toBase64Url(pair.publicKey),
                    sealedBy: USER
                }
            ]
        } as unknown as Mine['features'][number];
        const { conn, asked } = server([], { [TEAM.id]: [sealedFeature] });
        const personal = cellCipher(provider, 'whiteboard', keys);
        const cells = {
            perso: await personal.seal('clé du tableau 7', 'boardKey'),
            équipe: await shared.seal('clé du tableau 9', 'boardKey'),
            notes: await cellCipher(provider, 'notes', keys).seal('une note', 'boardKey')
        };
        const opened: (string | null)[] = [];
        let sealing = true;
        const elsewhere: ArchiveWorkspace = { id: 5, kind: 'shared', folder: 'Espaces/Autre' };
        await buildBrowserArchive({
            ...base,
            conn,
            cells: false,
            workspaces: [HOME, TEAM, elsewhere],
            modules: [
                boards(async (ctx) => {
                    const [home, team, other] = await Promise.all(ctx.workspaces.map((w) => w.opener()));
                    assert.ok(home && team);
                    sealing = 'seal' in home || 'seal' in team;
                    opened.push(
                        await home.open(cells.perso, 'boardKey'),
                        await team.open(cells.équipe, 'boardKey'),
                        await home.tryOpen(cells.notes, 'boardKey'),
                        await home.tryOpen(cells.équipe, 'boardKey'),
                        other === null ? 'aucune clé' : 'une clé'
                    );
                    // Redemandé, le même : les clés ne se rouvrent pas deux fois.
                    await ctx.workspaces[1].opener();
                })
            ]
        });
        assert.deepEqual(opened, ['clé du tableau 7', 'clé du tableau 9', null, null, 'aucune clé']);
        assert.equal(sealing, false);
        assert.deepEqual(asked.sort(), ['memberKeys.mine@4', 'memberKeys.mine@5']);
    });

    it('dit à chaque module ce que le titulaire a laissé de côté', async () => {
        const kept: Record<string, boolean> = {};
        const note =
            (id: string): ArchiveModule['run'] =>
            async (ctx) => {
                kept[`${id}.images`] = ctx.includes('images');
                kept[`${id}.autres`] = ctx.includes('autres');
            };
        await buildBrowserArchive({
            ...base,
            conn: server().conn,
            cells: false,
            workspaces: [HOME],
            leaveOut: ['whiteboard.images'],
            modules: [boards(note('whiteboard')), { id: 'notes', label: 'Notes', run: note('notes') }]
        });
        assert.deepEqual(kept, {
            'whiteboard.images': false,
            'whiteboard.autres': true,
            'notes.images': true,
            'notes.autres': true
        });
    });

    it('rouvre une session verrouillée par la clé du mot de passe, sans rien redemander, et la referme', async () => {
        const { conn, asked } = server();
        const locked = Object.assign(new Error('verrouillé'), { code: 'locked' });
        let calls = 0;
        const run = async (): Promise<string> => {
            calls += 1;
            if (calls === 1) throw locked;
            return 'ouvert';
        };
        const session = reopening(conn, 'clé-de-session');
        assert.equal(await session.unlocked(run), 'ouvert');
        assert.equal(await session.unlocked(run), 'ouvert');
        assert.deepEqual(asked, ['secrecy.unlock', 'clé-de-session']);
        await session.relock();
        await session.relock();
        assert.deepEqual(asked, ['secrecy.unlock', 'clé-de-session', 'secrecy.lock']);

        // Un autre refus, ou un compte sans chiffrement par mot de passe : rien n'est tenté, rien n'est refermé.
        const refused = Object.assign(new Error('refusé'), { code: 'forbidden' });
        const other = reopening(conn, 'clé-de-session');
        await assert.rejects(
            other.unlocked(() => Promise.reject(refused)),
            /refusé/
        );
        await other.relock();
        const plain = reopening(conn, null);
        await assert.rejects(
            plain.unlocked(() => Promise.reject(locked)),
            /verrouillé/
        );
        await plain.relock();
        assert.equal(asked.length, 3);
    });

    it('rend la session comme l’export l’a trouvée, qu’un module échoue ou non', async () => {
        const locked = Object.assign(new Error('verrouillé'), { code: 'locked' });
        const refusedOnce = (): (() => Promise<void>) => {
            let calls = 0;
            return async () => {
                calls += 1;
                if (calls === 1) throw locked;
            };
        };

        // Session verrouillée : rouverte pour le premier module, refermée après le dernier, qui échoue.
        const closed = server();
        const first = refusedOnce();
        const archive = await buildBrowserArchive({
            ...base,
            conn: closed.conn,
            cells: false,
            workspaces: [HOME],
            sessionKey: 'clé-de-session',
            modules: [
                boards(async (ctx) => {
                    await ctx.unlocked(first);
                    await ctx.workspaces[0].file('a.txt', text('a'));
                }),
                {
                    id: 'notes',
                    label: 'Notes',
                    run: async () => {
                        throw new Error('illisible');
                    }
                }
            ]
        });
        assert.deepEqual(archive.failed, ['Notes : illisible']);
        assert.deepEqual(closed.asked, ['secrecy.unlock', 'clé-de-session', 'secrecy.lock']);

        // Session déjà ouverte : rien n'est rouvert, rien n'est refermé.
        const opened = server();
        await buildBrowserArchive({
            ...base,
            conn: opened.conn,
            cells: false,
            workspaces: [HOME],
            sessionKey: 'clé-de-session',
            modules: [boards(async (ctx) => ctx.unlocked(async () => undefined))]
        });
        assert.deepEqual(opened.asked, []);

        // Un verrouillage refusé ne coûte pas l'archive.
        const stuck = server();
        const send = stuck.conn.send.bind(stuck.conn);
        const second = refusedOnce();
        const kept = await buildBrowserArchive({
            ...base,
            conn: {
                send: ((command: string, ...rest: unknown[]) =>
                    command === 'secrecy.lock'
                        ? Promise.reject(new Error('coupé'))
                        : (send as (...args: unknown[]) => Promise<unknown>)(
                              command,
                              ...rest
                          )) as ArchiveConnection['send']
            },
            cells: false,
            workspaces: [HOME],
            sessionKey: 'clé-de-session',
            modules: [
                boards(async (ctx) => {
                    await ctx.unlocked(second);
                    await ctx.workspaces[0].file('a.txt', text('a'));
                })
            ]
        });
        assert.deepEqual(kept.failed, []);
        assert.ok(kept.blob);
    });

    it('porte le nom de l’archive du jour', () => {
        assert.equal(browserArchiveName('camille', NOW), 'deveye-camille-2026-11-26-navigateur.zip');
    });
});

import type { FeatureE2eEntry } from '@deveye/types/sdk/server';

import { ENTRY_CELL, type PasswordPayload } from '../contracts/domain';
import type { PasswordRepo } from './repo';

function check(condition: unknown, message: string): asserts condition {
    if (!condition) throw new Error(message);
}

async function refused(attempt: Promise<unknown>, code: string, what: string): Promise<void> {
    try {
        await attempt;
    } catch (e) {
        const got = (e as { code?: string }).code;
        check(got === code, `${what} : refus « ${code} » attendu, reçu « ${got ?? (e as Error).message} »`);
        return;
    }
    throw new Error(`${what} : refus « ${code} » attendu, la commande a réussi`);
}

const ENTRY: PasswordPayload = {
    category: 'Essai',
    service: 'service-de-bout-en-bout',
    email: 'essai@example.test',
    password: 'mot-de-passe-de-bout-en-bout',
    status: 'active'
};

type Listed = { entries: { id: number; sealed: string | null }[] };

/** Une entrée du coffre, scellée par l'appareil : le serveur la range, la rend, et n'en lit rien. */
export const passwordE2e: FeatureE2eEntry<PasswordRepo> = {
    scenarios: [
        {
            id: 'vault',
            label: 'Une entrée du coffre, scellée par l’appareil',
            steps: [
                {
                    label: 'Enregistrer une entrée scellée',
                    run: async (ctx) => {
                        const cipher = await ctx.clientCipher();
                        const { passwordId } = await ctx.send<{ passwordId: number }>('password.add', {
                            sealed: await cipher.seal(JSON.stringify(ENTRY), ENTRY_CELL)
                        });
                        ctx.state.set('passwordId', passwordId);
                        ctx.defer('Retirer l’entrée', async () => {
                            await ctx.send('password.delete', { passwordId }).catch(() => undefined);
                        });
                        return `Entrée ${passwordId}, sous la clé ${cipher.kid}`;
                    }
                },
                {
                    label: 'La relire et l’ouvrir avec les clés de l’appareil',
                    run: async (ctx) => {
                        const { entries } = await ctx.send<Listed>('password.list', {});
                        const mine = entries.find((e) => e.id === ctx.state.get('passwordId'));
                        check(mine?.sealed, 'L’entrée ne revient pas scellée dans la liste');
                        const cipher = await ctx.clientCipher();
                        const opened = JSON.parse(await cipher.open(mine.sealed, ENTRY_CELL)) as PasswordPayload;
                        check(opened.password === ENTRY.password, 'Le mot de passe ouvert n’est pas celui scellé');
                    }
                },
                {
                    label: 'Vérifier que la base ne tient que la cellule scellée',
                    run: async (ctx) => {
                        const row = await ctx.repo.findById(
                            ctx.state.get('passwordId') as number,
                            ctx.account.workspaceId
                        );
                        check(row, 'L’entrée est introuvable en base');
                        check(row.content.startsWith('S1.'), 'La base ne tient pas une cellule de l’étage navigateur');
                        check(
                            !row.content.includes(ENTRY.password) && !row.content.includes(ENTRY.service),
                            'L’entrée est lisible en clair en base'
                        );
                    }
                },
                {
                    label: 'Refuser un contenu en clair, et une cellule d’une autre clé',
                    run: async (ctx) => {
                        const passwordId = ctx.state.get('passwordId');
                        await refused(
                            ctx.send('password.edit', { passwordId, sealed: JSON.stringify(ENTRY) }),
                            'validation',
                            'Un contenu en clair'
                        );
                        const cipher = await ctx.clientCipher();
                        const sealed = await cipher.seal(JSON.stringify(ENTRY), ENTRY_CELL);
                        const elsewhere = sealed.replace(/^S1\.\d+\./, `S1.${cipher.kid + 7}.`);
                        await refused(
                            ctx.send('password.edit', { passwordId, sealed: elsewhere }),
                            'conflict',
                            'Une cellule sous une clé qui n’est pas la courante'
                        );
                    }
                },
                {
                    label: 'La modifier, puis la retirer',
                    run: async (ctx) => {
                        const passwordId = ctx.state.get('passwordId') as number;
                        const cipher = await ctx.clientCipher();
                        const next = { ...ENTRY, password: 'un-autre-mot-de-passe' };
                        await ctx.send('password.edit', {
                            passwordId,
                            sealed: await cipher.seal(JSON.stringify(next), ENTRY_CELL)
                        });
                        const { entries } = await ctx.send<Listed>('password.list', {});
                        const mine = entries.find((e) => e.id === passwordId);
                        check(mine?.sealed, 'L’entrée modifiée ne revient pas');
                        const opened = JSON.parse(await cipher.open(mine.sealed, ENTRY_CELL)) as PasswordPayload;
                        check(opened.password === next.password, 'La modification n’a pas pris');
                        await ctx.send('password.delete', { passwordId });
                        const after = await ctx.send<Listed>('password.list', {});
                        check(!after.entries.some((e) => e.id === passwordId), 'L’entrée retirée est encore listée');
                    }
                }
            ]
        }
    ]
};

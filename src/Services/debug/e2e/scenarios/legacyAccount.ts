import type { AuthParamsResponse } from '@deveye/types';

import { hashPassword } from '@/auth/argon';
import { maintenance } from '@/Services/maintenance';
import type { TestSession } from '../accounts';
import { deviceAuthKey } from '../device';
import { check, expectRefusal, type E2eScenario } from '../scenario';

type LoginReply = { status: string };

const logIn = (account: TestSession, proof: { authKey: string } | { password: string }): Promise<LoginReply> =>
    account.client.api<LoginReply>('/api/auth/login', { username: account.username, ...proof });

/**
 * Un compte créé quand la connexion envoyait encore le mot de passe : sa clé
 * ne prouve rien, son mot de passe vaut une dernière fois, et le serveur le
 * fait alors passer à la clé. D'abord dans une session restée ouverte, puis à
 * la connexion.
 */
export const legacyAccount: E2eScenario = {
    id: 'core.legacyAccount',
    label: 'Première connexion d’un compte d’avant',
    sourceLabel: 'DevEye',
    accounts: 1,
    skip: () => (maintenance.siteDown() ? 'Le site est en maintenance' : null),
    steps: [
        {
            label: 'Dans sa session, une confirmation veut son mot de passe une fois, puis sa clé',
            run: async (ctx) => {
                const [account] = ctx.accounts;
                await ctx.deps.db.debug.ageTestAccount(account.userId, await hashPassword(account.password));
                const authKey = await deviceAuthKey(account.client, account.password);
                const confirm = (proof: { authKey: string } | { password: string }): Promise<unknown> =>
                    account.client.send('loginChecks.setEmail', { enabled: false, proof });
                await expectRefusal(confirm({ authKey }), 'conflict');
                await expectRefusal(confirm({ password: `${account.password}?` }), 'auth_invalid');
                await confirm({ password: account.password });
                const row = await ctx.deps.db.users.findById(account.userId);
                check(row?.auth_scheme === 'key', 'La confirmation n’a pas fait passer le compte à la clé');
                await expectRefusal(confirm({ password: account.password }), 'conflict');
                await confirm({ authKey });
            }
        },
        {
            label: 'Remettre le compte comme avant : le serveur annonce qu’un mot de passe peut encore partir',
            run: async (ctx) => {
                const [account] = ctx.accounts;
                account.client.close();
                await account.client.api('/api/auth/logout', {});
                await ctx.deps.db.debug.ageTestAccount(account.userId, await hashPassword(account.password));
                const params = await account.client.api<AuthParamsResponse>('/api/auth/params');
                check(params.passwordFallback, 'Le serveur n’annonce pas qu’un compte d’avant attend');
            }
        },
        {
            label: 'Ni sa clé ni un mot de passe faux ne l’ouvrent',
            run: async (ctx) => {
                const [account] = ctx.accounts;
                const authKey = await deviceAuthKey(account.client, account.password);
                await expectRefusal(logIn(account, { authKey }), 'auth_invalid');
                await expectRefusal(logIn(account, { password: `${account.password}?` }), 'auth_invalid');
                const row = await ctx.deps.db.users.findById(account.userId);
                check(row?.auth_scheme === 'password', 'Un refus a changé le schéma du compte');
            }
        },
        {
            label: 'Son mot de passe l’ouvre une dernière fois, et le compte passe à la clé',
            run: async (ctx) => {
                const [account] = ctx.accounts;
                const reply = await logIn(account, { password: account.password });
                check(reply.status === 'signedIn', 'Le mot de passe n’a pas ouvert de session');
                const row = await ctx.deps.db.users.findById(account.userId);
                check(row?.auth_scheme === 'key', 'Le compte n’est pas passé à la clé');
            }
        },
        {
            label: 'Ensuite seule sa clé l’ouvre',
            run: async (ctx) => {
                const [account] = ctx.accounts;
                await account.client.api('/api/auth/logout', {});
                await expectRefusal(logIn(account, { password: account.password }), 'auth_invalid');
                const authKey = await deviceAuthKey(account.client, account.password);
                const reply = await logIn(account, { authKey });
                check(reply.status === 'signedIn', 'La clé n’ouvre pas le compte passé');
                check((await account.client.http('/api/auth/me')).status === 200, 'Aucune session après la connexion');
            }
        }
    ]
};

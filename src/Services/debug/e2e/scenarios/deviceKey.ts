import { randomBytes } from 'node:crypto';

import { check, expectRefusal, type E2eContext, type E2eScenario } from '../scenario';

/**
 * La clé d'un appareil, de bout en bout, sans agent compilé : une machine
 * s'enrôle avec sa clé, puis son agent se présente sur sa socket. Le serveur
 * range la première clé, garde celle qu'il tient quand l'agent n'en annonce
 * pas, et remplace celle qui change.
 */

const key = (): string => randomBytes(32).toString('base64');

const state = (ctx: E2eContext) => ({
    deviceId: ctx.state.get('deviceId') as string,
    token: ctx.state.get('token') as string,
    first: ctx.state.get('first') as string
});

/** L'agent de la machine se présente, avec la clé qu'il annonce ou sans. */
const hello = (ctx: E2eContext, token: string, deviceKey?: string): Promise<void> =>
    ctx.newClient().agentHello(token, { agentVersion: '0.0.0-essai', deviceKey });

async function heldKey(ctx: E2eContext): Promise<string | null> {
    const { publicKey } = await ctx.accounts[0].client.send<{ publicKey: string | null }>('agent.deviceKey', {
        deviceId: state(ctx).deviceId
    });
    return publicKey;
}

export const deviceKey: E2eScenario = {
    id: 'core.deviceKey',
    label: 'La clé d’un appareil',
    sourceLabel: 'DevEye',
    accounts: 2,
    steps: [
        {
            label: 'Relier une machine : sa clé est rangée avec elle',
            run: async (ctx) => {
                const [owner] = ctx.accounts;
                const code = `ESSAI-${randomBytes(6).toString('hex').toUpperCase()}`;
                check(
                    await ctx.deps.db.debug.plantTestLinkCode(owner.userId, owner.workspaceId, code),
                    'Le code de liaison d’essai n’a pas été posé'
                );
                const first = key();
                const enrolled = await ctx
                    .newClient()
                    .api<{ deviceId: string; deviceToken: string }>('/api/agent/enroll', {
                        code,
                        name: 'Machine d’essai',
                        fingerprint: randomBytes(16).toString('hex'),
                        platform: 'linux',
                        deviceKey: first
                    });
                ctx.state.set('deviceId', enrolled.deviceId);
                ctx.state.set('token', enrolled.deviceToken);
                ctx.state.set('first', first);
                check(
                    (await heldKey(ctx)) === first,
                    'La clé jointe à l’enrôlement n’est pas celle que le serveur rend'
                );
            }
        },
        {
            label: 'Un agent qui n’annonce pas de clé laisse celle qui est rangée',
            run: async (ctx) => {
                const { token, first } = state(ctx);
                await hello(ctx, token);
                check((await heldKey(ctx)) === first, 'Un bonjour sans clé a touché à la clé rangée');
                await hello(ctx, token, first);
                check((await heldKey(ctx)) === first, 'La même clé annoncée a changé la clé rangée');
            }
        },
        {
            label: 'Une autre clé remplace la première',
            run: async (ctx) => {
                const { token, first } = state(ctx);
                const second = key();
                await hello(ctx, token, second);
                const held = await heldKey(ctx);
                check(held === second && held !== first, 'La nouvelle clé annoncée n’a pas remplacé l’ancienne');
            }
        },
        {
            label: 'Un autre compte n’obtient pas la clé de cette machine',
            run: async (ctx) => {
                const [, stranger] = ctx.accounts;
                await expectRefusal(
                    stranger.client.send('agent.deviceKey', { deviceId: state(ctx).deviceId }),
                    'not_found'
                );
            }
        }
    ]
};

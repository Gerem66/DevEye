import assert from 'node:assert/strict';
import { once } from 'node:events';
import net from 'node:net';
import { after, afterEach, before, describe, it, mock } from 'node:test';

import { ImapFlow, type FetchMessageObject } from 'imapflow';

import type { MailOAuthCredentials } from './client';

/**
 * La résolution de l'authentification d'une boîte OAuth, au moment où son jeton
 * d'accès arrive à terme. Ce qui se joue ici est la conduite à tenir : seul un
 * refus définitif du fournisseur est une impasse dont il faut sortir par une
 * reconnexion, tout le reste est un incident qui se rattrape au tour suivant.
 *
 * `OAUTH_GOOGLE_*` est posé AVANT le chargement du module, `env.ts` lisant
 * l'environnement à l'import : c'est la raison de l'import dynamique.
 */

process.env.OAUTH_GOOGLE_CLIENT_ID = 'google-client';
process.env.OAUTH_GOOGLE_CLIENT_SECRET = 'google-secret';
const { resolveAuth, MailReauthRequiredError, mapFetchedMessage, overConnection } = await import('./client');
const { OAuthTokenError } = await import('./oauth');

/** Une boîte Google dont le jeton d'accès est déjà hors délai. */
function expiredAccount(overrides: Partial<MailOAuthCredentials> = {}): MailOAuthCredentials {
    return {
        kind: 'oauth',
        provider: 'google',
        email: 'boite@exemple.com',
        accessToken: 'stale',
        refreshToken: 'refresh-token',
        expiresAt: Date.now() - 1000,
        proxy: null,
        ...overrides
    };
}

function answers(body: string, status = 200): void {
    mock.method(globalThis, 'fetch', async () => new Response(body, { status }));
}

afterEach(() => mock.restoreAll());

describe('resolveAuth : le renouvellement du jeton', () => {
    it('un refus définitif est une impasse : reconnexion requise, rien n’est persisté', async () => {
        answers('{"error":"invalid_grant","error_description":"Token has been expired or revoked."}', 400);
        let persisted = 0;
        const e = await resolveAuth(expiredAccount(), async () => void persisted++).then(
            () => null,
            (err: unknown) => err
        );
        assert.ok(e instanceof MailReauthRequiredError);
        assert.ok(e.cause instanceof OAuthTokenError);
        assert.equal(persisted, 0);
    });

    it('un incident passager ressort tel quel : l’annoncer « reconnectez-le » enverrait défaire ce qui marche', async () => {
        answers('{"error":"backend_error"}', 503);
        const e = await resolveAuth(expiredAccount()).then(
            () => null,
            (err: unknown) => err
        );
        assert.ok(e instanceof OAuthTokenError);
        assert.ok(!(e instanceof MailReauthRequiredError));
    });

    it('plus de jeton de rafraîchissement du tout : une impasse, et dite comme telle', async () => {
        const e = await resolveAuth(expiredAccount({ refreshToken: null })).then(
            () => null,
            (err: unknown) => err
        );
        assert.ok(e instanceof MailReauthRequiredError);
    });

    it('un renouvellement réussi rend le jeton neuf et le signale une fois', async () => {
        answers('{"access_token":"fresh","expires_in":3600}');
        const seen: string[] = [];
        const auth = await resolveAuth(expiredAccount(), async ({ accessToken }) => void seen.push(accessToken));
        assert.deepEqual(seen, ['fresh']);
        assert.equal(auth.imapAuth.accessToken, 'fresh');
        assert.equal(auth.smtpAuth.type === 'OAuth2' && auth.smtpAuth.accessToken, 'fresh');
    });

    it('un jeton encore valide ne déclenche aucun appel', async () => {
        const fetched = mock.method(globalThis, 'fetch', async () => new Response('{}'));
        const auth = await resolveAuth(expiredAccount({ expiresAt: Date.now() + 3_600_000 }));
        assert.equal(fetched.mock.callCount(), 0);
        assert.equal(auth.imapAuth.accessToken, 'stale');
    });
});

/**
 * imapflow laisse en chaîne une date que `new Date()` ne lit pas (un en-tête
 * `Date` de pourriel), malgré ses types : un seul message ainsi daté ferait
 * échouer la relève de toute la boîte.
 */
describe('mapFetchedMessage : la date d’un message', () => {
    const unreadable = 'Mon, 32 Oct 2026 10:00:00 +0200' as unknown as Date;

    function fetched(envelopeDate: Date, internalDate: Date | string): FetchMessageObject {
        return { seq: 1, uid: 7, flags: new Set(), envelope: { date: envelopeDate }, internalDate };
    }

    it('un en-tête Date illisible cède la place à la date de réception', () => {
        const msg = fetched(unreadable, new Date('2026-10-03T08:00:00Z'));
        assert.equal(mapFetchedMessage(msg).date, Date.parse('2026-10-03T08:00:00Z') / 1000);
    });

    it('sans aucune date lisible, le message est daté de sa relève', () => {
        const before = Math.floor(Date.now() / 1000);
        const { date } = mapFetchedMessage(fetched(unreadable, '32-Oct-2026 10:00:00 +0200'));
        assert.ok(date >= before && date <= Math.floor(Date.now() / 1000));
    });

    it('un en-tête Date lisible reste la date du message', () => {
        const msg = fetched(new Date('2026-10-01T12:00:00Z'), new Date('2026-10-03T08:00:00Z'));
        assert.equal(mapFetchedMessage(msg).date, Date.parse('2026-10-01T12:00:00Z') / 1000);
    });
});

/**
 * Un serveur qui accepte la connexion puis ne répond plus à rien. imapflow
 * émet alors `error` hors de toute promesse : sans écouteur, ces tests ne
 * voient pas un rejet, ils voient une exception non rattrapée.
 */
describe('overConnection : un serveur qui se tait une fois connecté', () => {
    const sockets = new Set<net.Socket>();
    const server = net.createServer((socket) => {
        sockets.add(socket);
        socket.on('error', () => {});
        socket.write('* OK [CAPABILITY IMAP4rev1] ready\r\n');
        socket.on('data', (chunk: Buffer) => {
            for (const line of chunk.toString().split('\r\n')) {
                // Ce qu'imapflow envoie avant de rendre la main à l'appelant.
                const [tag, command] = line.split(' ');
                if (command === 'LOGIN') socket.write(`${tag} OK [CAPABILITY IMAP4rev1] logged in\r\n`);
                if (command === 'LIST') socket.write(`* LIST (\\Noselect) "/" ""\r\n${tag} OK done\r\n`);
            }
        });
    });
    let port = 0;

    before(async () => {
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        port = (server.address() as net.AddressInfo).port;
    });

    after(async () => {
        for (const socket of sockets) socket.destroy();
        server.close();
        await once(server, 'close');
    });

    function client(): ImapFlow {
        return new ImapFlow({
            host: '127.0.0.1',
            port,
            secure: false,
            auth: { user: 'bob', pass: 'secret' },
            socketTimeout: 150,
            logger: false
        });
    }

    /** `once` de `node:events` rejetterait sur l'`error` qui précède la fermeture. */
    const closed = (c: ImapFlow) => new Promise<void>((resolve) => c.once('close', () => resolve()));

    it('une commande restée sans réponse échoue sur le délai dépassé', async () => {
        await assert.rejects(
            overConnection(client(), (c) => c.getMailboxLock('INBOX')),
            /Socket timeout/
        );
    });

    it('un silence trop long entre deux commandes fait échouer la suivante sur ce délai', async () => {
        await assert.rejects(
            overConnection(client(), async (c) => {
                await closed(c);
                await c.getMailboxLock('INBOX');
            }),
            /Socket timeout/
        );
    });

    it('une erreur de `fn` étrangère à la connexion n’est pas maquillée en délai dépassé', async () => {
        await assert.rejects(
            overConnection(client(), async (c) => {
                await closed(c);
                throw new Error('base indisponible');
            }),
            /base indisponible/
        );
    });
});

import { randomUUID } from 'node:crypto';
import { AGENT_ACK, AGENT_HELLO, type ErrorCode } from '@deveye/types';
import { FeatureError } from '@deveye/types/sdk/server';
import { request, WebSocket } from 'undici';

import { RUN_HEADER } from './gate';

const HTTP_TIMEOUT_MS = 15_000;
const COMMAND_TIMEOUT_MS = 20_000;

export interface HttpReply {
    status: number;
    body: string;
    /** Noms en minuscules, valeurs répétées jointes par `, `. */
    headers: Readonly<Record<string, string>>;
}

interface Pending {
    resolve(data: unknown): void;
    reject(error: Error): void;
    timer: ReturnType<typeof setTimeout>;
}

type Envelope = {
    requestId?: string;
    command: string;
    payload: { ok: true; data: unknown } | { ok: false; error: { code: string; message: string; details?: unknown } };
};

/** Un ordre reçu par un agent d'essai : sa charge, et s'il portait une signature. */
export interface AgentOrder<T> {
    payload: T;
    signed: boolean;
}

/** Un agent d'essai qui reste connecté : il lit ses ordres et y répond comme le ferait une machine. */
export interface TestAgent {
    send(command: string, payload: unknown): void;
    /** L'ordre suivant de cette commande, déjà reçu ou à venir. */
    next<T = unknown>(command: string): Promise<AgentOrder<T>>;
    /** Les ordres de cette commande déjà reçus et pas encore lus. */
    waiting(command: string): number;
    close(): void;
}

/**
 * Un navigateur sans navigateur : HTTP et socket vers ce serveur même, un pot
 * à cookies comme en a une page, et le jeton de l'essai sur chaque requête.
 * `host` est l'hôte que montre une page de l'app : les pages publiques ne
 * répondent qu'aux hôtes qu'elles servent, jamais à 127.0.0.1.
 */
export function createTestClient({
    base,
    host,
    runToken,
    signal
}: {
    base: string;
    host: string;
    runToken: string;
    signal: AbortSignal;
}) {
    const jar = new Map<string, string>();
    const pending = new Map<string, Pending>();
    const pushListeners = new Set<(command: string, data: unknown) => void>();
    let socket: WebSocket | null = null;

    const cookieHeader = (): string => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');

    const absorb = (setCookie: string): void => {
        const [pair, ...attributes] = setCookie.split(';');
        const eq = pair.indexOf('=');
        if (eq <= 0) return;
        const name = pair.slice(0, eq).trim();
        const value = pair.slice(eq + 1).trim();
        const expired = attributes.some((a) => {
            const [k, v = ''] = a.trim().split('=');
            if (k.toLowerCase() === 'max-age') return Number(v) <= 0;
            if (k.toLowerCase() === 'expires') return Date.parse(v) <= Date.now();
            return false;
        });
        if (expired || value === '') jar.delete(name);
        else jar.set(name, value);
    };

    const failAll = (reason: string): void => {
        for (const [id, p] of pending) {
            clearTimeout(p.timer);
            p.reject(new Error(reason));
            pending.delete(id);
        }
    };

    const client = {
        async http(
            path: string,
            init: { method?: 'GET' | 'POST'; body?: unknown; headers?: Record<string, string> } = {}
        ): Promise<HttpReply> {
            const headers: Record<string, string> = { host, [RUN_HEADER]: runToken, ...init.headers };
            if (jar.size > 0) headers.cookie = cookieHeader();
            let body: string | undefined;
            if (init.body !== undefined) {
                body = typeof init.body === 'string' ? init.body : JSON.stringify(init.body);
                headers['content-type'] ??= 'application/json';
            }
            // `request` plutôt que `fetch`, qui remplace l'en-tête Host par celui de l'adresse ; il ne suit pas les redirections.
            const response = await request(`${base}${path}`, {
                method: init.method ?? (body === undefined ? 'GET' : 'POST'),
                headers,
                body,
                signal: AbortSignal.any([signal, AbortSignal.timeout(HTTP_TIMEOUT_MS)])
            });
            for (const c of [response.headers['set-cookie'] ?? []].flat()) absorb(c);
            const replyHeaders: Record<string, string> = {};
            for (const [name, value] of Object.entries(response.headers)) {
                if (value !== undefined) replyHeaders[name.toLowerCase()] = [value].flat().join(', ');
            }
            return { status: response.statusCode, body: await response.body.text(), headers: replyHeaders };
        },

        /** Une route de l'API : ses données, ou le refus du serveur en `FeatureError`. */
        async api<T>(path: string, body?: unknown): Promise<T> {
            const reply = await client.http(path, body === undefined ? {} : { method: 'POST', body });
            let parsed: { ok?: boolean; data?: unknown; error?: { code: string; message: string } };
            try {
                parsed = JSON.parse(reply.body);
            } catch {
                throw new Error(`${path} : HTTP ${reply.status}, réponse illisible`);
            }
            if (parsed.ok === true) return parsed.data as T;
            throw new FeatureError(
                (parsed.error?.code ?? 'internal') as ErrorCode,
                `${path} : ${parsed.error?.message ?? `HTTP ${reply.status}`}`
            );
        },

        /** La socket d'une page connectée, avec les cookies du pot. Résout au cadre de session. */
        connect(): Promise<void> {
            client.close();
            return new Promise((resolve, reject) => {
                const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/ws`, {
                    headers: { cookie: cookieHeader(), [RUN_HEADER]: runToken }
                });
                socket = ws;
                let opened = false;
                const timer = setTimeout(() => reject(new Error('Socket : pas de cadre de session')), HTTP_TIMEOUT_MS);
                ws.addEventListener('message', (event) => {
                    let msg: Envelope;
                    try {
                        msg = JSON.parse(String(event.data));
                    } catch {
                        return;
                    }
                    if (!opened && msg.command === 'session') {
                        opened = true;
                        clearTimeout(timer);
                        if (msg.payload.ok) resolve();
                        else reject(new Error(`Socket refusée : ${msg.payload.error.message}`));
                        return;
                    }
                    const waiting = msg.requestId ? pending.get(msg.requestId) : undefined;
                    if (!msg.requestId && msg.payload.ok) {
                        for (const fn of [...pushListeners]) fn(msg.command, msg.payload.data);
                    }
                    if (!waiting || !msg.requestId) return;
                    pending.delete(msg.requestId);
                    clearTimeout(waiting.timer);
                    if (msg.payload.ok) waiting.resolve(msg.payload.data);
                    else
                        waiting.reject(
                            new FeatureError(
                                msg.payload.error.code as ErrorCode,
                                `${msg.command} : ${msg.payload.error.message}`,
                                msg.payload.error.details
                            )
                        );
                });
                ws.addEventListener('close', () => {
                    clearTimeout(timer);
                    if (!opened) reject(new Error('Socket fermée avant la session'));
                    failAll('Socket fermée');
                });
                ws.addEventListener('error', () => {
                    if (!opened) reject(new Error('Socket injoignable'));
                });
            });
        },

        /** Une commande par la socket et tout le dispatcheur ; rejette en `FeatureError` avec le code du serveur. */
        send<T = unknown>(command: string, input: unknown, opts: { workspaceId?: number } = {}): Promise<T> {
            const ws = socket;
            if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error('Socket non connectée'));
            const requestId = randomUUID();
            return new Promise<T>((resolve, reject) => {
                const timer = setTimeout(() => {
                    pending.delete(requestId);
                    reject(new Error(`${command} : pas de réponse en ${COMMAND_TIMEOUT_MS / 1000} s`));
                }, COMMAND_TIMEOUT_MS);
                pending.set(requestId, { resolve: (d) => resolve(d as T), reject, timer });
                ws.send(
                    JSON.stringify({
                        requestId,
                        command,
                        payload: input,
                        ...(opts.workspaceId !== undefined ? { workspaceId: opts.workspaceId } : {})
                    })
                );
            });
        },

        /** Une trame sans réponse, comme en poste une page sur la voie rapide (curseurs, canaux). */
        post(command: string, payload: unknown): void {
            if (!socket || socket.readyState !== WebSocket.OPEN) throw new Error('Socket non connectée');
            socket.send(JSON.stringify({ requestId: '-', command, payload }));
        },

        /** Ce que le serveur pousse sans qu'on le demande. Rend le désabonnement. */
        onPush(fn: (command: string, data: unknown) => void): () => void {
            pushListeners.add(fn);
            return () => pushListeners.delete(fn);
        },

        /** La socket est ouverte : sans elle, la page n'a plus de session. */
        connected(): boolean {
            return socket?.readyState === WebSocket.OPEN;
        },

        close(): void {
            failAll('Socket fermée');
            if (socket && socket.readyState <= WebSocket.OPEN) socket.close();
            socket = null;
        },

        /** Oublie la session : ce que fait une page qui se déconnecte. */
        forgetCookies(): void {
            jar.clear();
        },

        /**
         * Un agent qui se présente : sa socket sous son jeton, son bonjour, puis
         * il repart. Résout à l'accusé, quand le serveur a rangé ce qu'il annonce.
         */
        agentHello(deviceToken: string, payload: { agentVersion: string; deviceKey?: string }): Promise<void> {
            return new Promise((resolve, reject) => {
                const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/agent`, {
                    headers: { authorization: `Bearer ${deviceToken}`, [RUN_HEADER]: runToken }
                });
                const settle = (failure?: string): void => {
                    clearTimeout(timer);
                    if (ws.readyState <= WebSocket.OPEN) ws.close();
                    if (failure) reject(new Error(failure));
                    else resolve();
                };
                const timer = setTimeout(() => settle('Agent : pas d’accusé du serveur'), HTTP_TIMEOUT_MS);
                ws.addEventListener('open', () => ws.send(JSON.stringify({ command: AGENT_HELLO, payload })));
                ws.addEventListener('message', (event) => {
                    let msg: { command?: string };
                    try {
                        msg = JSON.parse(String(event.data));
                    } catch {
                        return;
                    }
                    if (msg.command === AGENT_ACK) settle();
                });
                ws.addEventListener('error', () => settle('Agent : socket refusée'));
            });
        },

        /**
         * Un agent qui reste : sa socket sous son jeton, son bonjour, puis les
         * ordres qu'il reçoit. Résout à l'accusé du bonjour.
         */
        agent(deviceToken: string, hello: { agentVersion: string; deviceKey?: string }): Promise<TestAgent> {
            return new Promise((resolve, reject) => {
                const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/agent`, {
                    headers: { authorization: `Bearer ${deviceToken}`, [RUN_HEADER]: runToken }
                });
                const inbox = new Map<string, AgentOrder<unknown>[]>();
                const waiters = new Map<string, ((order: AgentOrder<unknown>) => void)[]>();
                let greeted = false;
                const agent: TestAgent = {
                    send: (command, payload) => ws.send(JSON.stringify({ command, payload })),
                    next: <T>(command: string) =>
                        new Promise<AgentOrder<T>>((deliver, fail) => {
                            const ready = inbox.get(command)?.shift();
                            if (ready) return deliver(ready as AgentOrder<T>);
                            const timer = setTimeout(
                                () => fail(new Error(`Agent : aucun ordre ${command} en ${HTTP_TIMEOUT_MS / 1000} s`)),
                                HTTP_TIMEOUT_MS
                            );
                            const list = waiters.get(command) ?? [];
                            list.push((order) => {
                                clearTimeout(timer);
                                deliver(order as AgentOrder<T>);
                            });
                            waiters.set(command, list);
                        }),
                    waiting: (command) => inbox.get(command)?.length ?? 0,
                    close: () => {
                        if (ws.readyState <= WebSocket.OPEN) ws.close();
                    }
                };
                const timer = setTimeout(() => {
                    agent.close();
                    reject(new Error('Agent : pas d’accusé du serveur'));
                }, HTTP_TIMEOUT_MS);
                signal.addEventListener('abort', agent.close, { once: true });
                ws.addEventListener('open', () => agent.send(AGENT_HELLO, hello));
                ws.addEventListener('message', (event) => {
                    let msg: { command?: string; payload?: unknown; sig?: unknown };
                    try {
                        msg = JSON.parse(String(event.data));
                    } catch {
                        return;
                    }
                    if (typeof msg.command !== 'string') return;
                    if (!greeted && msg.command === AGENT_ACK) {
                        greeted = true;
                        clearTimeout(timer);
                        resolve(agent);
                        return;
                    }
                    const order = { payload: msg.payload, signed: msg.sig !== undefined };
                    const waiter = waiters.get(msg.command)?.shift();
                    if (waiter) waiter(order);
                    else inbox.set(msg.command, [...(inbox.get(msg.command) ?? []), order]);
                });
                ws.addEventListener('error', () => {
                    clearTimeout(timer);
                    reject(new Error('Agent : socket refusée'));
                });
            });
        }
    };
    return client;
}

export type TestClient = ReturnType<typeof createTestClient>;

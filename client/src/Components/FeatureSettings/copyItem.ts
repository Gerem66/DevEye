import type { CommandOutput, FeatureId, ItemCopyPlan, ItemCopyTarget } from '@deveye/types';
import { toHex } from '@deveye/types/crypto';
import type { ClientCipher } from '@deveye/types/sdk/client';

import { ws, WsError } from '@/api/ws';
import { cryptoProvider } from '@/crypto/provider';
import { clientCiphers } from '@/keys/ciphers';
import { moduleClient } from '@/sdk/registry';
import { ensureUnlocked, ensureUnlockedOn } from '@/stores/secrecy';
import { getActiveInstanceId, getActiveWorkspaceId, getWorkspacesHere } from '@/stores/workspace';

import { chunksOf, rebundle } from './copyBundle';

/**
 * Copier un élément vers un autre espace. Un seul chemin, que la cible soit ici
 * ou sur une instance distante : la source rend l'élément par tranches, ce
 * navigateur les remet une à une à la destination, qui le scelle sous sa clé.
 * Les deux serveurs ne se parlent pas, et une tranche ne vit ici que le temps
 * de passer de l'un à l'autre.
 *
 * Un élément chiffré par le navigateur part avec ses cellules scellées, que la
 * source ne sait pas ouvrir : ce navigateur prend alors le paquet entier, ouvre
 * chaque cellule avec ses clés et la rescelle pour l'arrivée, ou la remet en
 * clair là où l'arrivée n'a pas ce niveau, puis annonce le paquet qu'il a refait.
 *
 * Un élément scellé sous une clé à lui, que la source ne rend pas même en
 * cellules (`byClient`), ne passe pas par ces tranches : `carryItem` le confie
 * au client de son module.
 */

export interface CopyDestination {
    /** `null` : cette instance. */
    instanceId: number | null;
    workspaceId: number;
    /** Comment nommer l'instance dans l'invite de son coffre. */
    instanceLabel: string;
}

export type CopyStep = 'read' | 'transfer' | 'write';

/** Lire et sceller tout un arbre peut prendre des secondes : le délai par défaut d'une commande n'y suffit pas. */
const LONG_MS = 120_000;
/** La part de la barre que tient le transfert ; le reste va à la lecture et à l'écriture. */
const READ_SHARE = 0.08;
const WRITE_SHARE = 0.1;

function connections(to: CopyDestination) {
    const sourceWorkspaceId = getActiveWorkspaceId();
    const source = ws.connectionFor(getActiveInstanceId());
    const target = ws.connectionFor(to.instanceId);
    if (!source || sourceWorkspaceId === null) throw new WsError('closed', 'Espace d’origine indisponible');
    if (!target) throw new WsError('closed', 'Cette instance est déconnectée.');
    return { source, sourceWorkspaceId, target };
}

/** Ce que l'opération qui porte la copie lui confie. */
export interface CopyHooks {
    /** L'abandon : la copie s'arrête entre deux tranches, la destination jette ce qu'elle a reçu. */
    signal?: AbortSignal;
    /** Juste avant une invite de coffre : la copie a pu être réduite, il faut la ramener devant. */
    beforePrompt?: () => void;
}

/** Rejoue une fois après l'invite du coffre, quand la première tentative a répondu `locked`. */
async function unlocking<T>(run: () => Promise<T>, unlock: () => Promise<void>, hooks: CopyHooks): Promise<T> {
    try {
        return await run();
    } catch (e) {
        if (!(e instanceof WsError) || e.code !== 'locked') throw e;
        hooks.beforePrompt?.();
        await unlock();
        return run();
    }
}

/** Ce que la copie suppose des deux côtés, sans rien transférer : de quoi confirmer, ou refuser. */
export async function previewCopy(
    feature: FeatureId,
    itemId: string,
    to: CopyDestination
): Promise<{ plan: ItemCopyPlan; target: ItemCopyTarget }> {
    const { source, sourceWorkspaceId, target } = connections(to);
    const plan = await source.send('share.copyPlan', { feature, itemId }, { workspaceId: sourceWorkspaceId });
    const arrival = await target.send(
        'share.copyTarget',
        { feature, tier: plan.tier },
        { workspaceId: to.workspaceId }
    );
    return { plan, target: arrival };
}

/** Les clés de ce navigateur pour l'espace actif, l'opération ramenée devant si elles sont à demander. */
async function cipherHere(feature: FeatureId, hooks: CopyHooks): Promise<ClientCipher> {
    const held = await clientCiphers.peek(feature, 'workspace');
    if (held) return held;
    hooks.beforePrompt?.();
    return clientCiphers.cipher(feature, 'workspace');
}

/**
 * De quoi sceller pour l'espace personnel d'arrivée, qui est sous les clés de
 * son compte : celles d'ici quand l'instance est la même, celles du compte de
 * là-bas sinon, que son invite donne.
 */
async function cipherThere(
    feature: FeatureId,
    to: CopyDestination,
    here: ClientCipher,
    hooks: CopyHooks
): Promise<ClientCipher> {
    const active = getActiveInstanceId();
    if (to.instanceId !== active) {
        return clientCiphers.accountOn(to.instanceId, feature, () => {
            hooks.beforePrompt?.();
            return ensureUnlockedOn(to.instanceId, to.instanceLabel);
        });
    }
    // D'un espace personnel vers lui-même : les clés qui ouvrent sont celles qui scellent.
    const personal = getWorkspacesHere().find((w) => w.id === getActiveWorkspaceId())?.kind === 'personal';
    return personal ? here : clientCiphers.cipher(feature, 'account');
}

const UNOPENED = 'Cet élément ne s’ouvre pas avec les clés de ce navigateur : copie annulée, rien n’a été écrit.';

type Outgoing = CommandOutput<'share.copyExport'>;

export async function copyItem(
    feature: FeatureId,
    itemId: string,
    to: CopyDestination,
    onProgress: (step: CopyStep, value: number) => void,
    hooks: CopyHooks = {}
): Promise<string> {
    const { source, sourceWorkspaceId, target } = connections(to);
    const from = { workspaceId: sourceWorkspaceId };
    const into = { workspaceId: to.workspaceId };

    onProgress('read', 0);
    // Les clés du navigateur avant la lecture : leur invite ouvre aussi le
    // coffre d'ici, et un compte qui redonne son mot de passe à chaque action
    // ne le donne ainsi qu'une fois.
    const plan = await source.send('share.copyPlan', { feature, itemId }, from);
    let here = plan.tier === 'client' ? await cipherHere(feature, hooks) : null;
    // Un élément gardé se lit coffre ouvert : le `locked` d'ici rouvre celui d'ici.
    const manifest: Outgoing = await unlocking(
        () => source.send('share.copyExport', { feature, itemId }, { ...from, timeoutMs: LONG_MS }),
        ensureUnlocked,
        hooks
    );
    hooks.signal?.throwIfAborted();
    const transfer = 1 - READ_SHARE - WRITE_SHARE;
    const chunk = (index: number) => source.send('share.copyChunk', { exportId: manifest.exportId, index }, from);
    let importId: string;

    if (manifest.tier === 'client') {
        // Le paquet entier passe par ici : la première moitié du transfert le lit, la seconde le remet.
        const parts: string[] = [];
        for (let index = 0; index < manifest.chunks; index += 1) {
            hooks.signal?.throwIfAborted();
            onProgress('transfer', READ_SHARE + (transfer * index) / (2 * manifest.chunks));
            parts.push((await chunk(index)).data);
        }
        here ??= await cipherHere(feature, hooks);
        const arrival = await target.send('share.copyTarget', { feature, tier: 'client' }, into);
        const there = arrival.tier === 'client' ? await cipherThere(feature, to, here, hooks) : null;
        const json = await rebundle(parts.join(''), manifest.cells, here, there, arrival.tier);
        if (json === null) throw new WsError('conflict', UNOPENED);
        const bytes = new TextEncoder().encode(json);
        const out = chunksOf(json);
        hooks.signal?.throwIfAborted();
        ({ importId } = await target.send(
            'share.copyBegin',
            {
                feature,
                bytes: bytes.length,
                chunks: out.length,
                sha256: toHex(await (await cryptoProvider()).sha256(bytes))
            },
            into
        ));
        for (const [index, data] of out.entries()) {
            hooks.signal?.throwIfAborted();
            onProgress('transfer', READ_SHARE + transfer / 2 + (transfer * index) / (2 * out.length));
            await target.send('share.copyPut', { importId, index, data }, into);
        }
    } else {
        ({ importId } = await target.send(
            'share.copyBegin',
            { feature, bytes: manifest.bytes, chunks: manifest.chunks, sha256: manifest.sha256 },
            into
        ));
        for (let index = 0; index < manifest.chunks; index += 1) {
            hooks.signal?.throwIfAborted();
            onProgress('transfer', READ_SHARE + (transfer * index) / manifest.chunks);
            const { data } = await chunk(index);
            await target.send('share.copyPut', { importId, index, data }, into);
        }
    }

    hooks.signal?.throwIfAborted();
    onProgress('write', 1 - WRITE_SHARE);
    // Le palier de session de l'arrivée veut SON coffre ouvert : le second mot de
    // passe, celui du compte de là-bas. Le paquet attend côté serveur.
    const { itemId: copied } = await unlocking(
        () => target.send('share.copyCommit', { importId, feature }, { ...into, timeoutMs: LONG_MS }),
        () => ensureUnlockedOn(to.instanceId, to.instanceLabel),
        hooks
    );
    onProgress('write', 1);
    return copied;
}

const NO_CARRIER = 'Cette fonctionnalité ne sait pas porter cet élément vers un autre espace.';

/**
 * Un élément que la source ne sait pas lire (`byClient`), copié ou déplacé par
 * le client de son module, à qui ce navigateur remet les clés des deux côtés :
 * il l'ouvre ici et l'écrit là-bas, puis le retire d'ici quand `leave`.
 * `sealedThere` : l'arrivée a des clés de navigateur, la copie y reste scellée.
 */
export async function carryItem(
    feature: FeatureId,
    itemId: string,
    to: CopyDestination,
    opts: { sealedThere: boolean; leave: boolean },
    onProgress: (step: CopyStep, value: number) => void,
    hooks: CopyHooks = {}
): Promise<string> {
    const carry = moduleClient(feature)?.carryItem;
    if (!carry) throw new WsError('validation', NO_CARRIER);
    onProgress('read', 0);
    const here = await cipherHere(feature, hooks);
    const there = opts.sealedThere ? await cipherThere(feature, to, here, hooks) : null;
    hooks.signal?.throwIfAborted();
    return carry({
        itemId,
        to: { instanceId: to.instanceId, workspaceId: to.workspaceId },
        here,
        there,
        leave: opts.leave,
        unlockedThere: (run) => unlocking(run, () => ensureUnlockedOn(to.instanceId, to.instanceLabel), hooks),
        signal: hooks.signal ?? new AbortController().signal,
        report: (value) => onProgress('transfer', Math.min(1, Math.max(0, value)))
    });
}

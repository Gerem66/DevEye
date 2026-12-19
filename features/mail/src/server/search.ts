import type { SearchObject } from 'imapflow';

import type { MailMessageSummary } from '../contracts/domain';
import { foldForSearch, queryDayStart, type MailQuery, type MailQueryText } from '../contracts/query';

/**
 * Une recherche analysée, face à ses deux juges : l'enveloppe en cache, et le
 * serveur de mail. Le cache ne tient ni le corps ni les destinataires en
 * copie : il ne sait donc pas tout dire, et ce module dit ce qu'il sait.
 */

/** Ce qu'une enveloppe dit d'un message, en cache ou tout juste relevée. */
export type EnvelopeFacts = Pick<
    MailMessageSummary,
    'subject' | 'from' | 'to' | 'date' | 'flags' | 'hasAttachments' | 'snippet'
>;

/** Les champs dont l'enveloppe en cache tient tout : ce qu'elle en dit est le dernier mot. */
function isEnvelopeField(text: MailQueryText): boolean {
    return text.field === 'from' || text.field === 'subject';
}

/**
 * La recherche se juge-t-elle entièrement sur une enveloppe ? Vrai tant qu'aucun
 * critère de texte ne vise le corps ni les destinataires. Les règles de tri s'en
 * servent pour ranger une arrivée sans interroger le serveur de mail.
 */
export function isEnvelopeExact(query: MailQuery): boolean {
    return query.texts.every(isEnvelopeField);
}

/**
 * Le message correspond-il, à coup sûr, d'après son enveloppe ? Jamais de faux
 * oui : un critère que l'enveloppe ne sait pas trancher (un mot exclu qui
 * pourrait être dans le corps, un destinataire exclu qui pourrait être en
 * copie) répond non, et la jambe distante de la recherche rattrape.
 */
export function matchesLocally(query: MailQuery, message: EnvelopeFacts): boolean {
    if (query.seen !== null && message.flags.seen !== query.seen) return false;
    if (query.flagged !== null && message.flags.flagged !== query.flagged) return false;
    if (query.hasAttachment !== null && message.hasAttachments !== query.hasAttachment) return false;
    if (query.after !== null && message.date < queryDayStart(query.after)) return false;
    if (query.before !== null && message.date >= queryDayStart(query.before)) return false;
    if (query.texts.length === 0) return true;

    const from = foldForSearch(`${message.from?.name ?? ''} ${message.from?.address ?? ''}`);
    const to = foldForSearch(message.to.map((a) => `${a.name ?? ''} ${a.address}`).join(' '));
    const subject = foldForSearch(message.subject);
    const snippet = foldForSearch(message.snippet);
    const haystacks: Record<MailQueryText['field'], string> = {
        from,
        to,
        subject,
        body: snippet,
        any: `${subject} ${from} ${to} ${snippet}`
    };
    return query.texts.every((text) => {
        const hit = haystacks[text.field].includes(foldForSearch(text.value));
        if (!text.negated) return hit;
        return isEnvelopeField(text) && !hit;
    });
}

function textKey(text: MailQueryText): SearchObject {
    const { value } = text;
    switch (text.field) {
        case 'from':
            return { from: value };
        case 'subject':
            return { subject: value };
        // `BODY` et non `TEXT`, qui lit aussi les en-têtes bruts : une recherche
        // tomberait sur des chaînes `Received:` et des Message-ID.
        case 'body':
            return { body: value };
        case 'to':
            return { or: [{ to: value }, { cc: value }] };
        case 'any':
            return { or: [{ subject: value }, { from: value }, { to: value }, { cc: value }, { body: value }] };
    }
}

/**
 * La recherche en clés IMAP : une par critère de texte, à croiser. IMAP joint
 * par ET les clés d'une recherche et un critère « partout » est un OU entre
 * champs, donc plusieurs ne tiennent pas dans une seule. L'état et les dates
 * accompagnent chacune. `within` borne à une plage d'UID (les arrivées d'une
 * relève, pour une règle) : une plage et non une liste, qui ferait une commande
 * aussi longue que la relève est grosse. `avec:pj` n'a pas de clé IMAP : il se
 * filtre sur les enveloppes.
 *
 * Les dates visent l'en-tête `Date` (`SENTSINCE`, `SENTBEFORE`), celle que le
 * cache garde et que la liste affiche.
 */
export function toImapSearches(query: MailQuery, within?: { fromUid: number; toUid: number }): SearchObject[] {
    const base: SearchObject = {};
    if (query.seen !== null) base.seen = query.seen;
    if (query.flagged !== null) base.flagged = query.flagged;
    if (query.after !== null) base.sentSince = new Date(queryDayStart(query.after) * 1000);
    if (query.before !== null) base.sentBefore = new Date(queryDayStart(query.before) * 1000);
    if (within) base.uid = `${within.fromUid}:${within.toUid}`;
    if (query.texts.length === 0) return [Object.keys(base).length === 0 ? { all: true } : base];
    return query.texts.map((text) => ({ ...base, ...(text.negated ? { not: textKey(text) } : textKey(text)) }));
}

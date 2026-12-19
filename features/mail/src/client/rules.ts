import { buildFolderTree, depthFirstIds, folderPathLabel } from './folderTree';

import { parseMailQuery } from '../contracts/query';

import type { MailFolder, MailRule } from '../contracts/domain';

/** Le reproche fait à la recherche d'une règle, ou `null` : vide, elle n'en mérite pas encore. */
export function ruleQueryIssue(text: string): string | null {
    return parseMailQuery(text).issues[0]?.message ?? null;
}

/** La recherche peut-elle devenir une règle : au moins un critère, et rien d'illisible. */
export function isRuleQueryReady(text: string): boolean {
    const { issues, empty } = parseMailQuery(text);
    return !empty && issues.length === 0;
}

export interface RuleGroup {
    /** `null` : le dossier d'arrivée a quitté la boîte, ces règles ne rangent plus rien. */
    folderId: number | null;
    label: string;
    rules: MailRule[];
}

export const ORPHAN_RULES_LABEL = 'Dossier introuvable';

/** Les règles par dossier d'arrivée, dans l'ordre de l'arbre ; les orphelines ferment la liste. */
export function groupRules(rules: readonly MailRule[], folders: readonly MailFolder[]): RuleGroup[] {
    const known = new Set(folders.map((folder) => folder.id));
    const groups: RuleGroup[] = [];
    for (const folderId of depthFirstIds(buildFolderTree(folders))) {
        const own = rules.filter((rule) => rule.folderId === folderId);
        if (own.length > 0) groups.push({ folderId, label: folderPathLabel(folders, folderId), rules: own });
    }
    const orphans = rules.filter((rule) => rule.folderId === null || !known.has(rule.folderId));
    if (orphans.length > 0) groups.push({ folderId: null, label: ORPHAN_RULES_LABEL, rules: orphans });
    return groups;
}

/** Combien de règles rangent dans chaque dossier. */
export function ruleCounts(rules: readonly MailRule[]): ReadonlyMap<number, number> {
    const counts = new Map<number, number>();
    for (const rule of rules) {
        if (rule.folderId !== null) counts.set(rule.folderId, (counts.get(rule.folderId) ?? 0) + 1);
    }
    return counts;
}

export type RuleEffectInput =
    | {
          mode: 'create';
          /** Le nom du dossier d'arrivée, `null` tant qu'aucun n'est choisi. */
          target: string | null;
          markRead: boolean;
          /**
           * Le dossier dont les messages partent tout de suite, et combien la
           * recherche en a trouvé (`count` à `null` : la recherche a changé
           * depuis, on ne sait plus). `null` : rien ne part tout de suite.
           */
          existing: { folder: string; count: number | null; truncated: boolean } | null;
      }
    | { mode: 'edit'; target: string | null; markRead: boolean; enabled: boolean };

/** Ce que la règle va faire, en une phrase, telle que le formulaire la montre avant d'enregistrer. */
export function ruleEffect(input: RuleEffectInput): string {
    if (input.target === null) {
        return input.mode === 'edit'
            ? 'Cette règle n’a plus de dossier : choisissez-en un pour qu’elle range à nouveau.'
            : 'Choisissez le dossier où ranger les messages qui correspondent.';
    }
    const to = `« ${input.target} »`;
    const read = input.markRead ? ', marqué comme lu' : '';
    if (input.mode === 'edit') {
        if (!input.enabled) return 'Cette règle est en pause : elle ne range rien.';
        return `Chaque nouveau message de la boîte de réception qui correspond est rangé dans ${to}${read}.`;
    }

    const later = `Chaque nouveau message de la boîte de réception qui correspond sera rangé dans ${to}${read}.`;
    const { existing } = input;
    if (existing === null) return later;
    const from = `« ${existing.folder} »`;
    if (existing.count === 0 && !existing.truncated) {
        return `Aucun message de ${from} ne correspond pour l’instant. ${later}`;
    }
    const all = input.markRead ? ' Tous y arrivent marqués comme lus.' : '';
    const now =
        existing.count === null
            ? `Les messages de ${from} qui correspondent partent`
            : existing.truncated
              ? `Les messages trouvés dans ${from}, plus de ${existing.count}, partent`
              : existing.count === 1
                ? `Le message trouvé dans ${from} part`
                : `Les ${existing.count} messages trouvés dans ${from} partent`;
    return `${now} tout de suite dans ${to}, puis chaque nouveau message de la boîte de réception qui correspond.${all}`;
}

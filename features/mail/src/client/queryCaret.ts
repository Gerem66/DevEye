import { useLayoutEffect, useRef } from 'react';

/**
 * Le curseur d'un champ de recherche que la barre de filtres récrit : où il
 * se tient au moment du geste, et où le reposer une fois le texte changé, pour
 * que la frappe continue là où le mot-clé s'arrête. `ref` va sur l'élément
 * qui entoure le champ.
 */
export function useQueryCaret(value: string) {
    const ref = useRef<HTMLDivElement | null>(null);
    const pending = useRef<number | null>(null);

    useLayoutEffect(() => {
        const caret = pending.current;
        if (caret === null) return;
        pending.current = null;
        const input = ref.current?.querySelector('input');
        input?.focus();
        input?.setSelectionRange(caret, caret);
    }, [value]);

    return {
        ref,
        caretAt: (): number => ref.current?.querySelector('input')?.selectionStart ?? value.length,
        /** À appeler juste avant d'écrire le texte ; sans `caret`, le curseur reste où le navigateur le laisse. */
        placeAfterWrite: (caret: number | undefined): void => {
            pending.current = caret ?? null;
        }
    };
}

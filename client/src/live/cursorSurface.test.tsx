import assert from 'node:assert/strict';
import { test } from 'node:test';
import { render, screen } from '@testing-library/react';

import { ViewScope } from '@/telemetry/ViewScope';
import { useCursorsOff, useLiveCursorsOff } from './cursorSurface';

/**
 * La coupure des curseurs tient à la vue qui la demande : elle ne touche pas
 * une autre vue, tient tant qu'un appelant la demande, et tombe avec lui.
 */

function Off({ active }: { active: boolean }) {
    useLiveCursorsOff(active);
    return null;
}

function Probe({ view }: { view: string }) {
    return <output data-testid={view}>{useCursorsOff(view) ? 'coupés' : 'émis'}</output>;
}

const state = (view: string): string => screen.getByTestId(view).textContent;

test('une vue coupe ses curseurs sans toucher ceux d’une autre', () => {
    const { rerender, unmount } = render(
        <>
            <ViewScope id='whiteboard'>
                <Off active />
            </ViewScope>
            <Probe view='whiteboard' />
            <Probe view='notes' />
        </>
    );
    assert.equal(state('whiteboard'), 'coupés');
    assert.equal(state('notes'), 'émis');

    rerender(
        <>
            <ViewScope id='whiteboard'>
                <Off active={false} />
            </ViewScope>
            <Probe view='whiteboard' />
            <Probe view='notes' />
        </>
    );
    assert.equal(state('whiteboard'), 'émis');
    unmount();
});

test('la coupure tient tant qu’un appelant la demande, et tombe au démontage', () => {
    const tree = (first: boolean, second: boolean) => (
        <>
            <ViewScope id='whiteboard'>
                {first && <Off active />}
                {second && <Off active />}
            </ViewScope>
            <Probe view='whiteboard' />
        </>
    );
    const { rerender } = render(tree(true, true));
    assert.equal(state('whiteboard'), 'coupés');
    rerender(tree(false, true));
    assert.equal(state('whiteboard'), 'coupés');
    rerender(tree(false, false));
    assert.equal(state('whiteboard'), 'émis');
});

test('hors de toute vue, rien n’est coupé', () => {
    render(
        <>
            <Off active />
            <Probe view='whiteboard' />
        </>
    );
    assert.equal(state('whiteboard'), 'émis');
});

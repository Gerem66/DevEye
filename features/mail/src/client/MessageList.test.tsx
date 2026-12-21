import assert from 'node:assert/strict';
import { test } from 'node:test';
import { render, screen } from '@testing-library/react';

import type { MailMessageSummary } from '../contracts/domain';
import { MessageList } from './MessageList';

function message(id: number, date: Date): MailMessageSummary {
    return {
        id,
        accountId: 1,
        folderId: 1,
        uid: id,
        subject: `Objet ${id}`,
        from: { name: null, address: `expediteur${id}@example.org` },
        to: [],
        date: Math.floor(date.getTime() / 1000),
        flags: { seen: true, flagged: false, answered: false, draft: false },
        hasAttachments: false,
        snippet: ''
    };
}

const noop = () => {};

test('le jour même et la veille se lisent en toutes lettres, les jours d’avant en jour/mois', (t) => {
    // Un 1er du mois : la veille tombe dans le mois précédent.
    t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 2, 1, 9, 0).getTime() });
    render(
        <MessageList
            messages={[
                message(1, new Date(2026, 2, 1, 0, 5)),
                message(2, new Date(2026, 1, 28, 23, 50)),
                message(3, new Date(2026, 1, 27, 12, 0))
            ]}
            selectedId={null}
            checkedIds={new Set()}
            onToggleChecked={noop}
            onSelect={noop}
            onToggleSeen={noop}
            onToggleFlagged={noop}
            onDelete={noop}
            onLoadMore={noop}
            hasMore={false}
            loading={false}
            loadFailed={false}
            emptyLabel={null}
            scrollRootRef={{ current: null }}
        />
    );
    const dates = screen.getAllByText(/^(Aujourd’hui|Hier|\d\d\/\d\d)$/).map((el) => el.textContent);
    assert.deepEqual(dates, ['Aujourd’hui', 'Hier', '27/02']);
});

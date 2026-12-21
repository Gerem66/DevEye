import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pinKey, toBase64Url, type KeyPins } from '@deveye/types/crypto';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import MemberKeyTrust from './index';
import type { MemberKey } from './memberKeys';

const SACHA = 2;
const KEY: MemberKey = { publicKey: toBase64Url(new Uint8Array(32).fill(1)), fingerprint: '248B-2LWR-4BMA-6UEM-RJ3L' };
const OTHER = toBase64Url(new Uint8Array(32).fill(2));

/** Le carnet de papier d'un compte : ce qu'il retient, et ce qu'on lui demande de confirmer. */
function paper(start: KeyPins | null, refusal?: Error) {
    let pins = start;
    const listeners = new Set<() => void>();
    const confirmed: [number, string][] = [];
    return {
        confirmed,
        pins: () => pins,
        confirm: async (userId: number, publicKey: string) => {
            if (refusal) throw refusal;
            confirmed.push([userId, publicKey]);
            pins = pinKey(pins ?? new Map(), userId, publicKey, true);
            for (const fn of listeners) fn();
        },
        subscribe: (fn: () => void) => {
            listeners.add(fn);
            return () => listeners.delete(fn);
        }
    };
}

/** Le geste de comparaison, sous l'une ou l'autre de ses formes. Le terme du glossaire est un bouton aussi. */
const gesture = (): HTMLElement | null => screen.queryByRole('button', { name: /^J’ai / });

const view = (book: ReturnType<typeof paper>, props: { own?: boolean; quiet?: boolean } = {}) =>
    render(<MemberKeyTrust userId={SACHA} username='Sacha' memberKey={KEY} book={book} {...props} />);

test('sans les clés de l’onglet, l’empreinte seule : rien ne dit ce que le compte en retient', () => {
    view(paper(null));
    assert.ok(screen.getByText(KEY.fingerprint));
    assert.ok(!gesture());
    assert.ok(!screen.queryByRole('alert'));
});

test('une clé retenue sans avoir été comparée propose de le dire, puis s’en souvient', async () => {
    const book = paper(pinKey(new Map(), SACHA, KEY.publicKey, false));
    view(book);
    assert.ok(!screen.queryByText('Comparée avec Sacha'));

    await userEvent.click(screen.getByRole('button', { name: 'J’ai comparé avec Sacha' }));
    assert.ok(await screen.findByText('Comparée avec Sacha'));
    assert.deepEqual(book.confirmed, [[SACHA, KEY.publicKey]]);
    assert.ok(!gesture());
});

test('une clé jamais vue se compare aussi, sans alerte', () => {
    view(paper(new Map()));
    assert.ok(screen.getByRole('button', { name: 'J’ai comparé avec Sacha' }));
    assert.ok(!screen.queryByRole('alert'));
});

test('une clé qui n’est plus celle retenue alerte, et demande d’avoir vérifié avant de rien transmettre', async () => {
    const book = paper(pinKey(new Map(), SACHA, OTHER, true));
    view(book);
    const alert = screen.getByRole('alert').textContent ?? '';
    assert.match(alert, /Clé changée/);
    assert.match(alert, /La clé de compte de Sacha n’est plus celle que vous connaissiez/);
    assert.match(alert, /a désactivé puis réactivé le chiffrement par mot de passe, ou remplacé sa clé de compte/);
    assert.match(alert, /vérifiez avec elle avant de lui redonner l’accès/);
    assert.ok(!screen.queryByText('Comparée avec Sacha'));

    await userEvent.click(screen.getByRole('button', { name: 'J’ai vérifié avec Sacha' }));
    assert.ok(await screen.findByText('Comparée avec Sacha'));
    assert.ok(!screen.queryByRole('alert'));
    assert.deepEqual(book.confirmed, [[SACHA, KEY.publicKey]]);
});

test('en mode discret, rien tant que la clé n’a pas changé', () => {
    const { unmount } = view(paper(pinKey(new Map(), SACHA, KEY.publicKey, false)), { quiet: true });
    assert.ok(!screen.queryByText(KEY.fingerprint));
    unmount();

    view(paper(pinKey(new Map(), SACHA, OTHER, false)), { quiet: true });
    assert.ok(screen.getByText(KEY.fingerprint));
    assert.ok(screen.getByRole('alert'));
});

test('sa propre clé ne se compare pas avec soi-même', () => {
    view(paper(pinKey(new Map(), SACHA, OTHER, true)), { own: true });
    assert.ok(screen.getByText(KEY.fingerprint));
    assert.ok(!gesture());
    assert.ok(!screen.queryByRole('alert'));
});

test('l’invite du mot de passe refermée ne dit rien, une panne se dit', async () => {
    const cancelled = Object.assign(new Error('cancelled'), { code: 'locked' });
    const { unmount } = view(paper(new Map(), cancelled));
    await userEvent.click(screen.getByRole('button', { name: 'J’ai comparé avec Sacha' }));
    assert.ok(!screen.queryByRole('alert'));
    unmount();

    view(paper(new Map(), new Error('Cette instance est déconnectée.')));
    await userEvent.click(screen.getByRole('button', { name: 'J’ai comparé avec Sacha' }));
    assert.match((await screen.findByRole('alert')).textContent ?? '', /n’a pas pu être confirmée|déconnectée/);
});

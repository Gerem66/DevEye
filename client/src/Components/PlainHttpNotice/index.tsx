import { useEffect, useState } from 'react';

import { cryptoProvider } from '@/crypto/provider';

/**
 * À poser là où un écran montre ce que le navigateur chiffre. Rien tant que la
 * page dispose des fonctions de chiffrement du navigateur ; servie en http,
 * elle ne les a pas, ses clés sont des octets ordinaires que la page peut
 * relire, et cette phrase le dit. Sans style propre : elle prend la classe
 * qu'on lui donne.
 */
export default function PlainHttpNotice({
    className,
    provider = cryptoProvider
}: {
    className?: string;
    provider?: () => Promise<{ kind: 'webcrypto' | 'pure' }>;
}) {
    const [plain, setPlain] = useState(false);
    useEffect(() => {
        let mounted = true;
        void provider().then(
            (p) => mounted && setPlain(p.kind === 'pure'),
            () => undefined
        );
        return () => {
            mounted = false;
        };
    }, [provider]);
    if (!plain) return null;
    return (
        <p className={className}>
            Cette page est ouverte en http : votre navigateur chiffre sans ses protections habituelles, et ses clés
            restent lisibles par la page. Ouvrez DevEye en https pour les retrouver.
        </p>
    );
}

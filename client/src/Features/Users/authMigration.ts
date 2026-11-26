import type { AdminUser } from '@deveye/types';

/**
 * Où en est le passage des comptes à la clé de connexion. Tant qu'un compte
 * n'y est pas, la page de connexion renvoie le mot de passe après un refus :
 * à zéro, ce renvoi ne sert plus à personne et peut être retiré.
 */
export function authMigration(users: readonly Pick<AdminUser, 'authScheme'>[]): { left: number; text: string } {
    const left = users.filter((u) => u.authScheme === 'password').length;
    if (left === 0) {
        return {
            left,
            text: 'Connexion sans mot de passe envoyé : tous les comptes y sont passés. Le renvoi du mot de passe ne sert plus.'
        };
    }
    const waiting = left === 1 ? '1 compte doit' : `${left} comptes doivent`;
    return {
        left,
        text: `Connexion sans mot de passe envoyé : ${waiting} encore se connecter une fois, sur ${users.length}. D’ici là, un mot de passe refusé à la connexion est renvoyé tel quel.`
    };
}

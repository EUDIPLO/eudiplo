/** What the question needs of a user, as `ManagedUserDto` has it. */
interface UserToDelete {
  username: string;
  createdByEudiplo: boolean;
  roles: readonly string[];
}

/** Shown after a delete. The Keycloak account may stay, so it does not say "deleted". */
export const USER_REMOVED_MESSAGE = 'User removed from the tenant';

/** What the backend does with the Keycloak account: it deletes only some that EUDIPLO created. */
function accountNote(user: UserToDelete): string {
  // First, as such an account keeps access to every tenant, whoever created it.
  if (user.roles.includes('tenants:manage')) {
    return 'The account stays in Keycloak with its roles and only leaves this tenant: it can still manage all tenants. To delete it or take that role away, use Keycloak.';
  }
  if (!user.createdByEudiplo) {
    return 'The account stays in Keycloak and only loses access to this tenant: EUDIPLO did not create it, or created it before version 12.0. Its username stays taken. To delete it, use Keycloak.';
  }
  return 'The account is deleted in Keycloak and cannot be restored. If it also has roles in other applications there, or may manage tenants through a group, it stays and only leaves this tenant.';
}

/** Question before a user is deleted, on the list and on the user's page. */
export function userDeleteQuestion(user: UserToDelete): string {
  return `Delete user "${user.username}"?\n\n${accountNote(user)}`;
}

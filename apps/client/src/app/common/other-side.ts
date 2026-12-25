import {
  type ConfigurationSide,
  SIDE_MANAGE_ROLE,
  sidesNotManaged,
} from '../services/resource-roles';
import type { Role } from '../services/role-grants';
import { joinList } from '../utils/join-list';
import { errorCodeOf, getApiErrorMessage } from '../utils/error-message';

/**
 * A side the caller does not manage that uses a resource both sides share: a
 * trust list, a federation trust anchor or a webhook endpoint. The backend
 * refuses to change such a resource with `403 USED_BY_OTHER_SIDE`.
 */
export interface OtherSideUse {
  side: ConfigurationSide;
  /** The manage role the change needs as well. */
  role: string;
  /** What of that side uses the resource, such as "2 verification configs"; unset when not known. */
  by?: string;
}

function isSide(value: unknown): value is ConfigurationSide {
  return value === 'issuance' || value === 'presentation';
}

/**
 * The sides a `403 USED_BY_OTHER_SIDE` names with the roles it asks for; empty
 * for any other error. `requiredRoles` holds one role for each of `sides`.
 */
export function otherSideUsesOf(error: unknown): OtherSideUse[] {
  if (errorCodeOf(error) !== 'USED_BY_OTHER_SIDE') return [];
  const { sides, requiredRoles } = error as { sides?: unknown; requiredRoles?: unknown };
  const roles = Array.isArray(requiredRoles) ? requiredRoles : [];
  return (Array.isArray(sides) ? sides : []).flatMap((side, index) => {
    if (!isSide(side)) return [];
    const role: unknown = roles[index];
    return [{ side, role: typeof role === 'string' ? role : SIDE_MANAGE_ROLE[side] }];
  });
}

/**
 * The uses a page sees, of the sides the caller does not manage. `seen` names
 * what the page found for a side, '' when it found nothing or could not look.
 */
export function otherSideUsesSeen(
  hasRole: (role: Role) => boolean,
  seen: Record<ConfigurationSide, string>
): OtherSideUse[] {
  const sides = (Object.keys(seen) as ConfigurationSide[]).filter((side) => seen[side]);
  return sidesNotManaged(hasRole, sides).map((side) => ({
    side,
    role: SIDE_MANAGE_ROLE[side],
    by: seen[side],
  }));
}

/**
 * Why `action` on `subject` (such as "this trust list") needs more than the
 * caller's role, for example "The presentation side uses this trust list (2
 * verification configs), so changing it also needs the presentation:manage
 * role, which you do not have. tenant:admin includes it."; '' without uses.
 */
export function otherSideReason(
  subject: string,
  uses: readonly OtherSideUse[],
  action = 'changing it'
): string {
  if (!uses.length) return '';
  const sides = joinList(uses.map(({ side }) => side));
  const by = uses.flatMap((use) => (use.by ? [use.by] : []));
  const roles = joinList(uses.map(({ role }) => role));
  const many = uses.length > 1;
  return (
    `The ${sides} side${many ? 's use' : ' uses'} ${subject}` +
    (by.length ? ` (${joinList(by)})` : '') +
    `, so ${action} also needs the ${roles} role${many ? 's' : ''}, which you do not have.` +
    ` tenant:admin includes ${many ? 'them' : 'it'}.`
  );
}

/**
 * Message for a failed change of a resource both sides share: for a `403
 * USED_BY_OTHER_SIDE`, `fallback` with the sides and roles it names; undefined
 * for any other error, which the caller words as before. `wayOut` is a sentence
 * that follows, such as "Or choose another ID." for a create.
 */
export function otherSideRefusal(
  error: unknown,
  fallback: string,
  subject: string,
  action?: string,
  wayOut?: string
): string | undefined {
  const uses = otherSideUsesOf(error);
  if (!uses.length) return undefined;
  const reason = otherSideReason(subject, uses, action);
  return `${fallback}: ${reason.charAt(0).toLowerCase()}${reason.slice(1)}${wayOut ? ` ${wayOut}` : ''}`;
}

/** {@link otherSideRefusal}, else the backend's message as `getApiErrorMessage` words it. */
export function changeErrorMessage(
  error: unknown,
  fallback: string,
  subject: string,
  action?: string
): string {
  return otherSideRefusal(error, fallback, subject, action) ?? getApiErrorMessage(error, fallback);
}

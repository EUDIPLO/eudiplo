import {
  type ConfigurationSide,
  SIDE_MANAGE_ROLE,
  sidesNotManaged,
} from '../services/resource-roles';
import type { Role } from '../services/role-grants';
import { joinList } from '../utils/join-list';
import { apiErrorDetail, errorCodeOf } from '../utils/error-message';

/**
 * `errorCode` of the 403 that refuses a change to a resource both sides share (a
 * trust list, a federation trust anchor or a webhook endpoint) because a side
 * the caller does not manage uses it.
 */
const REFERENCED_BY_OTHER_SIDE = 'REFERENCED_BY_OTHER_SIDE';

/**
 * The sentence of such a 403, which names the resource and the missing role,
 * such as 'Trust list "issuers" is used for presentations, so this also needs
 * the role presentation:manage.'; undefined for any other error. A page keeps
 * it on screen, since the reason outlasts the request.
 */
export function referencedByOtherSide(error: unknown): string | undefined {
  if (errorCodeOf(error) !== REFERENCED_BY_OTHER_SIDE) return undefined;
  return (
    apiErrorDetail(error) ?? 'A side you do not manage uses this, so changing it needs its role.'
  );
}

/** A side the caller does not manage that a page sees using such a resource. */
export interface OtherSideUse {
  side: ConfigurationSide;
  /** The manage role the change needs as well. */
  role: string;
  /** What of that side uses the resource, such as "2 verification configs". */
  by: string;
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

/** What the backend and the documentation call the use by a side. */
const USED_FOR: Record<ConfigurationSide, string> = {
  issuance: 'issuance',
  presentation: 'presentations',
};

/**
 * Why changing `subject` (such as "This trust list") needs more than the
 * caller's role, for example "This trust list is used for presentations (2
 * verification configs), so changing it also needs the presentation:manage
 * role, which you do not have. tenant:admin includes it."; '' without uses.
 */
export function otherSideReason(subject: string, uses: readonly OtherSideUse[]): string {
  if (!uses.length) return '';
  const usedFor = joinList(uses.map(({ side, by }) => `${USED_FOR[side]} (${by})`));
  const roles = joinList(uses.map(({ role }) => role));
  const many = uses.length > 1;
  return (
    `${subject} is used for ${usedFor}, so changing it also needs the ${roles}` +
    ` role${many ? 's' : ''}, which you do not have. tenant:admin includes ${many ? 'them' : 'it'}.`
  );
}

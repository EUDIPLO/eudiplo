import type { WebhookEndpointEntity } from '@eudiplo/sdk-core';
import type { Role } from '../services/jwt.service';
import { SHARED_WRITE_ROLES } from '../services/resource-roles';

/** A side a webhook endpoint is recorded for (`sides` of the endpoint). */
export type EndpointSide = WebhookEndpointEntity['sides'][number];

/** The role that manages each side, and what the pages call the side. */
export const ENDPOINT_SIDES: Record<EndpointSide, { role: Role; label: string }> = {
  issuance: { role: 'issuance:manage', label: 'issuance' },
  presentation: { role: 'presentation:manage', label: 'presentations' },
};

/** One list per side, so that a binding gets the same value on every check. */
const ONLY: Record<EndpointSide, readonly Role[]> = {
  issuance: [ENDPOINT_SIDES.issuance.role],
  presentation: [ENDPOINT_SIDES.presentation.role],
};

type HasRole = (role: Role) => boolean;
type Sides = Pick<Partial<WebhookEndpointEntity>, 'sides'> | undefined;

/**
 * The roles for `appRequiresRole` on an action that changes the endpoint: the
 * manage role of a recorded side the caller lacks, which the backend then
 * requires, else either manage role. What uses the endpoint besides its
 * recorded sides is not known here; the backend has the final say.
 */
export function rolesToChangeEndpoint(endpoint: Sides, hasRole: HasRole): readonly Role[] {
  const missing = (endpoint?.sides ?? []).find((side) => !hasRole(ENDPOINT_SIDES[side].role));
  return missing ? ONLY[missing] : SHARED_WRITE_ROLES;
}

/**
 * The side that a change or a new signing secret by this caller records on
 * the endpoint: its own, when it manages only one side and none is recorded.
 */
export function sideRecordedByChange(endpoint: Sides, hasRole: HasRole): EndpointSide | undefined {
  if (endpoint?.sides?.length) return undefined;
  const managed = (Object.keys(ENDPOINT_SIDES) as EndpointSide[]).filter((side) =>
    hasRole(ENDPOINT_SIDES[side].role)
  );
  return managed.length === 1 ? managed[0] : undefined;
}

/**
 * The answer to a change of an endpoint that a side the caller does not
 * manage uses, and to creating one under an ID such a side already names.
 */
export const USED_BY_OTHER_SIDE =
    "(code USED_BY_OTHER_SIDE) The endpoint, or the ID a new one is given, is used by a side the caller does not manage: a side the endpoint is recorded for (`sides`) needs its manage role; a presentation config that names it, or presentation sessions or undelivered events of them, need presentation:manage; a credential config, or issuance sessions or undelivered events of them, need issuance:manage. `sides` and `requiredRoles` name what is missing; tenant:admin includes both roles";

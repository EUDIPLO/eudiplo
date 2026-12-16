/**
 * A shadow NestJS reports with `routeConflictPolicy.shadow`: two routes that
 * can match the same request, `winner` registered first.
 */
export interface RouteShadow {
    method: string;
    shadowed: string;
    winner: string;
}

const SHADOW_MESSAGE =
    /^Route (\S+) (\S+) \(.*\) is shadowed by \S+ (\S+) \(.*\)\./;

/** Reads a NestJS shadow warning; `undefined` for any other message. */
export function parseRouteShadow(message: string): RouteShadow | undefined {
    const match = SHADOW_MESSAGE.exec(message);
    if (!match) return undefined;
    const [, method, shadowed, winner] = match;
    return { method, shadowed, winner };
}

function segments(path: string): string[] {
    return path.toLowerCase().split("/").filter(Boolean);
}

/** A whole segment that is one parameter: `:id`, not `:name.:ext`. */
function isParameter(segment: string): boolean {
    return /^:\w+$/.test(segment);
}

/** A segment this check compares: a literal or one whole parameter. */
function isComparable(segment: string): boolean {
    return isParameter(segment) || /^[\w.-]+$/.test(segment);
}

/**
 * Whether the shadowed route can never be reached because the winner,
 * registered first, matches every request it matches: `/key-chain/:id`
 * before `/key-chain/providers`, or `/session/:id` before
 * `/session/:sessionId`. The other way round the overlap is intended: the
 * literal route takes its one path, the parameter route the rest. Express
 * matches paths in any case, so they are compared lower-cased.
 *
 * Only literal and whole-parameter segments are compared, which is all the
 * controllers declare. Any other shape (a wildcard, an optional group, a
 * mixed segment such as `:name.:ext`) is reported too, so that a new route
 * shape gets a look instead of passing unchecked.
 */
export function isUnreachable({ shadowed, winner }: RouteShadow): boolean {
    const own = segments(shadowed);
    const other = segments(winner);
    if (![...own, ...other].every(isComparable)) return true;
    if (own.length !== other.length) return false;
    return other.every(
        (segment, index) => isParameter(segment) || segment === own[index],
    );
}

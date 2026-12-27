import { Injectable, type PipeTransform } from "@nestjs/common";
import { canonicalUuid } from "../shared/utils/canonical-uuid.util.js";

/**
 * The session ID of a path in the spelling EUDIPLO stores, so that a route
 * finds the session and everything stored under its ID, whatever the column
 * type and database.
 */
@Injectable()
export class SessionIdPipe implements PipeTransform<string, string> {
    transform(id: string): string {
        return canonicalUuid(id);
    }
}

/** The session ID an audit entry records for a route with `SessionIdPipe`. */
export const auditedSessionId = ({
    params,
}: {
    params: Record<string, string | undefined>;
}): string | undefined =>
    params.id === undefined ? undefined : canonicalUuid(params.id);

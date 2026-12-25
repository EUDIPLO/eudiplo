import { ForbiddenException } from "@nestjs/common";
import { UsedByOtherSideError } from "../domain/configuration-side.js";

/** The `403` for a {@link UsedByOtherSideError}. */
export class UsedByOtherSideException extends ForbiddenException {
    constructor(error: UsedByOtherSideError) {
        super({
            code: "USED_BY_OTHER_SIDE",
            message: error.message,
            sides: error.sides,
            requiredRoles: error.requiredRoles,
        });
    }
}

/**
 * Throws `error` again, a {@link UsedByOtherSideError} as its `403`. For a
 * controller, or a service that answers with HTTP exceptions.
 */
export function throwUsedByOtherSide(error: unknown): never {
    if (error instanceof UsedByOtherSideError) {
        throw new UsedByOtherSideException(error);
    }
    throw error;
}

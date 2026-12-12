import type { SessionClaimsHolder } from "../ports/session-claims-holder.js";

/**
 * The holders of data that goes with session claims. Other modules register
 * theirs when they start, so the session module does not depend on them.
 */
export class SessionClaimsHolders {
    private readonly holders: SessionClaimsHolder[] = [];

    register(holder: SessionClaimsHolder): void {
        this.holders.push(holder);
    }

    all(): readonly SessionClaimsHolder[] {
        return this.holders;
    }
}

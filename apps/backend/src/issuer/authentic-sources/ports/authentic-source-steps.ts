/** The authentic source authorization step of an interactive authorization. */
export interface AuthenticSourceStep {
    authSession: string;
    tenantId: string;
    /** The issuance session (the offer the wallet redeems), if any. */
    sessionId?: string;
    sourceId: string;
}

/** The interactive authorization sessions, as far as this step needs them. */
export interface AuthenticSourceSteps {
    /**
     * The step that a `request_uri` of a `redirect_to_web` interaction
     * names, when the current action of its auth session is an authentic
     * source authorization. The `request_uri` is used up: it starts one
     * authorization, in one browser.
     */
    take(
        tenantId: string,
        requestUri: string,
        now: Date,
    ): Promise<AuthenticSourceStep | undefined>;
    /**
     * Marks the step as completed, so that the wallet's follow-up request
     * with its `code_verifier` advances.
     * @returns the wallet's `redirect_uri` from the interactive
     * authorization request, if it sent one; undefined when the auth session
     * is gone or expired
     */
    complete(
        tenantId: string,
        authSession: string,
        now: Date,
    ): Promise<{ redirectUri?: string } | undefined>;
}

export const AUTHENTIC_SOURCE_STEPS = Symbol("AUTHENTIC_SOURCE_STEPS");

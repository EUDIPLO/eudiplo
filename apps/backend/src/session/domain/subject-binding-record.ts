/** Result of a subject-binding check: whether the source claims belong to the presented person. */
export type SubjectBindingOutcome = "match" | "mismatch" | "incomplete";

/** What the check did with the outcome, as configured per outcome. */
export type SubjectBindingDecision = "issue" | "defer" | "reject";

/** Where the compared source claims came from. */
export type SubjectBindingStage =
    | "credential_request"
    | "deferred_completion"
    /** The holder binding of an authentic source (ETSI TS 119 478). */
    | "authentic_source";

export type SubjectBindingFieldResult =
    | "match"
    | "mismatch"
    | "missing_presented"
    | "missing_source";

/**
 * One compared claim pair. Values are kept as digests only: the event
 * register's keyed digest of the base64url SHA-256 of the session ID, a zero
 * byte and the normalised value.
 */
export interface SubjectBindingFieldRecord {
    presented: Array<string | number>;
    source: Array<string | number>;
    result: SubjectBindingFieldResult;
    presentedDigest?: string;
    sourceDigest?: string;
}

/** Evidence of one subject-binding check, stored on the session without claim values. */
export interface SubjectBindingRecord {
    credentialConfigurationId: string;
    stage: SubjectBindingStage;
    outcome: SubjectBindingOutcome;
    action: SubjectBindingDecision;
    /** Credential query ID of the presented credential that was compared. */
    credentialQueryId?: string;
    /** ISO 8601 time of the check. */
    checkedAt: string;
    fields: SubjectBindingFieldRecord[];
}

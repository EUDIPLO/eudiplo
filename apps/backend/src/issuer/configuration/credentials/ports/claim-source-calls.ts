import type { SessionData } from "../../../../session/domain/session-data.js";
import type { AuthorizationIdentity } from "../domain/authorization-identity.js";
import type { ClaimPath } from "../domain/claim-source-values.js";
import type { ClaimSourceRef } from "../schemas/claim-sources.schema.js";

export const CLAIM_SOURCE_CALLS = Symbol("CLAIM_SOURCE_CALLS");

/** Who answered, as an authentic source answer names it. */
export interface ClaimSourceAttestation {
    provider: string;
    authenticSource?: string;
}

/** What a claim source is asked for one credential request. */
export interface ClaimSourceQuery {
    session: SessionData;
    credentialConfigurationId: string;
    /** Claims the source is permitted for. */
    paths: ClaimPath[];
    identity?: AuthorizationIdentity;
    credentials?: unknown[];
}

/** The answer of a claim source. */
export type ClaimSourceAnswer =
    | {
          status: "answered";
          /** Values by `claimPathKey`, only for the requested paths. */
          values: Map<string, unknown>;
          /** When the source retrieved the data. */
          retrievedAt: Date;
          /** When the data stops being valid, if the source says so. */
          validUntil?: Date;
          /**
           * Session ID the answer carried (attribute providers); undefined
           * when it carried none. A source EUDIPLO itself binds to the
           * session (an authentic source) reports the session's ID.
           */
          session: string | undefined;
          /** The answer as received, for its digest in the event register. */
          raw: unknown;
          attestedBy?: ClaimSourceAttestation;
      }
    /** The source asked to wait (an attribute provider's deferred answer). */
    | { status: "deferred"; raw: unknown }
    /**
     * The person who authorised at the authentic source is held for review
     * by its holder binding (subject-binding action `defer`).
     */
    | { status: "held" };

/** One attribute checked with ETSI TS 119 478 I2 Verify. */
export interface AttributeToVerify {
    attributeIdentifier: string;
    attributeValue: Record<string, unknown>;
}

/** The answer of an I2 Verify call. */
export type AttributeVerifyAnswer =
    | {
          status: "answered";
          results: Array<{
              attributeIdentifier: string;
              attributeVerificationResult: string;
              attributeValue?: Record<string, unknown>;
          }>;
          raw: unknown;
          attestedBy?: ClaimSourceAttestation;
      }
    | { status: "held" };

/**
 * Calls the sources of the claim source rules. A source that errors or
 * times out rejects; the caller counts it as unavailable.
 */
export interface ClaimSourceCalls {
    query(
        source: ClaimSourceRef,
        query: ClaimSourceQuery,
    ): Promise<ClaimSourceAnswer>;
    /** I2 Verify at an authentic source (`etsi-119478`). */
    verify(
        sourceId: string,
        query: Omit<ClaimSourceQuery, "paths">,
        attributes: AttributeToVerify[],
    ): Promise<AttributeVerifyAnswer>;
}

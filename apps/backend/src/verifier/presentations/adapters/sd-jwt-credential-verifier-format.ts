import { Injectable } from "@nestjs/common";
import { decodeJwt } from "jose";
import { PinoLogger } from "nestjs-pino";
import {
    SdJwtVerificationError,
    SdjwtvcverifierService,
} from "../credential/sdjwtvcverifier/sdjwtvcverifier.service.js";
import { shortVerificationMessage } from "../credential/verification-failure.js";
import type {
    CredentialVerificationContext,
    CredentialVerificationResult,
    CredentialVerifierFormat,
    Oid4vpPresentationBinding,
} from "../domain/credential-verifier-format.js";
import {
    type ClaimSelectionResult,
    type DcqlClaimQuery,
    evaluateClaimSelection,
    isClaimSelectionSatisfied,
} from "../domain/dcql-claim-policy.js";
import type { TransactionDataKeyBinding } from "../domain/transaction-data-binding.js";
import { requestedSdJwtClaims } from "../domain/unrequested-claims.js";

/**
 * SD-JWT VC verifier format. The verifier throws `SdJwtVerificationError`
 * (or a library error) on failure; the classified signature/trust failures
 * are reported as a `verified: false` result, like mdoc, so callers can
 * attribute them to the credential. The requested claims, with or without
 * `claim_sets`, are matched against the disclosed claims here, by claims
 * path pointer (OID4VP 1.0 §7), not by the library's `requiredClaimKeys`:
 * those are dotted keys with `.` and `~` escaped, which a claim name such as
 * a URI would not match.
 */
@Injectable()
export class SdJwtCredentialVerifierFormat implements CredentialVerifierFormat {
    readonly format = "dc+sd-jwt";

    constructor(
        private readonly verifier: SdjwtvcverifierService,
        private readonly logger: PinoLogger,
    ) {
        this.logger.setContext(SdJwtCredentialVerifierFormat.name);
    }

    async verify(
        credential: string,
        context: CredentialVerificationContext,
    ): Promise<CredentialVerificationResult> {
        const binding = context.binding;
        if (binding.protocol !== "openid4vp") {
            throw new Error(
                `SD-JWT VC cannot be verified for protocol '${binding.protocol}'`,
            );
        }

        let result: Awaited<ReturnType<SdjwtvcverifierService["verify"]>>;
        try {
            result = await this.verifier.verify(credential, {
                keyBindingNonce: binding.sessionNonce!,
                keyBindingAudience: this.keyBindingAudience(binding),
                ...context.options,
            });
        } catch (error) {
            if (!(error instanceof SdJwtVerificationError)) {
                throw error;
            }
            return {
                verified: false,
                failure: {
                    type: error.failureType,
                    reason: error.verboseReason,
                    message: `SD-JWT VC verification failed for credential "${context.credentialId}": ${shortVerificationMessage(error.failureType)}`,
                },
            };
        }
        const payload = (result.payload ?? {}) as Record<string, unknown>;

        // The requested claims, claim sets and `values` are checked on the
        // disclosed payload.
        const selections = context.claimSets ?? [context.claims ?? []];
        const results = selections.map((selectedClaims) =>
            evaluateClaimSelection(payload, selectedClaims),
        );
        const satisfied = results.some(isClaimSelectionSatisfied);
        const claimSetSatisfied = context.claimSets ? satisfied : undefined;

        if (claimSetSatisfied !== false) {
            this.logger.debug(
                {
                    credentialId: context.credentialId,
                    disclosedClaimKeys: Object.keys(result.payload ?? {}),
                },
                "SD-JWT-VC disclosed claims after verification",
            );
        }

        return {
            verified: true,
            claims: context.dropUnrequestedClaims
                ? this.requestedClaims(
                      credential,
                      payload,
                      selections[results.findIndex(isClaimSelectionSatisfied)],
                      context,
                  )
                : subjectClaims(payload),
            credentialType:
                typeof payload.vct === "string" ? payload.vct : undefined,
            provenance: result.provenance,
            missingClaims: context.claimSets ? [] : results[0].missing,
            mismatchedClaims: satisfied ? [] : mismatchedClaims(results),
            claimSetSatisfied,
            // Checked against the request's transaction data once every
            // credential is verified, since an entry referencing several
            // credentials needs its hash in only one of them.
            keyBinding: (result.kb?.payload ?? {}) as TransactionDataKeyBinding,
        };
    }

    /**
     * The disclosed claims the query requests, by the claims or claim set
     * the credential satisfies. A credential that satisfies none is refused
     * by the caller, so its claims are not used.
     */
    private requestedClaims(
        credential: string,
        payload: Record<string, unknown>,
        satisfied: DcqlClaimQuery[] | undefined,
        context: CredentialVerificationContext,
    ): Record<string, unknown> {
        if (!satisfied) return {};
        const { claims, dropped } = requestedSdJwtClaims(
            subjectClaims(payload),
            satisfied,
            subjectClaims(decodeJwt(credential.split("~", 1)[0])),
        );
        if (dropped.length > 0) {
            this.logger.info(
                { credentialId: context.credentialId, droppedClaims: dropped },
                "Dropped claims the DCQL query did not request",
            );
        }
        return claims;
    }

    /**
     * The KB-JWT audience is the verifier's client_id; over the DC API it is
     * the expected origin (`origin:<origin>`), falling back to the client_id.
     */
    private keyBindingAudience(
        binding: Oid4vpPresentationBinding,
    ): string | undefined {
        const defaultAudience =
            binding.request?.client_id ?? binding.sessionClientId;

        if (!binding.useDcApi) {
            return defaultAudience;
        }

        const expectedOrigin = binding.request?.expected_origins?.[0];
        const normalizedOrigin = normalizeDcApiOrigin(expectedOrigin);
        if (normalizedOrigin) {
            return `origin:${normalizedOrigin}`;
        }

        this.logger.warn(
            {
                sessionId: binding.sessionId,
                expectedOrigin,
                defaultAudience,
            },
            "Missing or invalid expected_origin for DC API; falling back to client_id for SD-JWT key binding audience",
        );
        return defaultAudience;
    }
}

/** The payload without holder key and status reference, which are no claims about the subject. */
function subjectClaims(
    payload: Record<string, unknown>,
): Record<string, unknown> {
    return { ...payload, cnf: undefined, status: undefined };
}

/** The mismatched claims of all selections, without duplicates. */
function mismatchedClaims(results: ClaimSelectionResult[]): string[] {
    return [...new Set(results.flatMap((result) => result.mismatched))];
}

function normalizeDcApiOrigin(origin: string | undefined): string | undefined {
    if (!origin) {
        return undefined;
    }

    const trimmed = origin.trim();
    if (!trimmed) {
        return undefined;
    }

    const withoutPrefix = trimmed.startsWith("origin:")
        ? trimmed.slice("origin:".length)
        : trimmed;
    const withProtocol = /^https?:\/\//i.test(withoutPrefix)
        ? withoutPrefix
        : `http://${withoutPrefix}`;

    try {
        const parsed = new URL(withProtocol);
        if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
            return undefined;
        }

        return parsed.origin;
    } catch {
        return undefined;
    }
}

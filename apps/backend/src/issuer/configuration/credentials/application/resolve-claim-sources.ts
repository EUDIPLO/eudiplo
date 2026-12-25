import { EVENT_REASONS } from "../../../../event-register/domain/event-reasons.js";
import type { EventRecorder } from "../../../../event-register/ports/event-recorder.js";
import type { SessionData } from "../../../../session/domain/session-data.js";
import type { AuthorizationIdentity } from "../domain/authorization-identity.js";
import {
    type ClaimPath,
    claimPathKey,
    dottedClaimPath,
    isJsonObject,
    removeClaim,
    writeClaim,
} from "../domain/claim-source-values.js";
import {
    CredentialClaimsResolutionError,
    type CredentialClaimsResult,
    DEFAULT_DEFERRED_INTERVAL,
} from "../domain/credential-claims.js";
import {
    SubjectBindingRejected,
    SubjectBindingSessionMismatch,
} from "../domain/subject-binding.js";
import type {
    ClaimSourceAnswer,
    ClaimSourceAttestation,
    ClaimSourceCalls,
} from "../ports/claim-source-calls.js";
import type {
    ClaimSourceRef,
    ClaimSourceRule,
    ClaimSources,
} from "../schemas/claim-sources.schema.js";

/** Prefix of the ETSI TS 119 478 verification result URIs. */
const RESULT = "http://uri.etsi.org/19478/VerificationResult/"; // NOSONAR: identifier from ETSI TS 119 478, never fetched
const MATCH_WITH_VARIATION = `${RESULT}MatchWithVariation`;
/** ETSI TS 119 478 verification results that count as verified. */
const VERIFIED_RESULTS: ReadonlySet<string> = new Set([
    `${RESULT}Match`,
    MATCH_WITH_VARIATION,
]);

/** Clock difference tolerated for a `retrieved_at` in the future. */
const MAX_CLOCK_SKEW_MS = 60_000;

/**
 * Whether data retrieved at `retrievedAt` is at most `maxAgeSeconds` old.
 * A time further in the future than the tolerated clock skew is not
 * believed: it would otherwise pass any maximum age.
 */
function isRecentEnough(
    retrievedAt: Date,
    now: Date,
    maxAgeSeconds: number,
): boolean {
    const age = now.getTime() - retrievedAt.getTime();
    return age >= -MAX_CLOCK_SKEW_MS && age <= maxAgeSeconds * 1000;
}

export interface ResolveClaimSourcesInput {
    session: SessionData;
    credentialConfigurationId: string;
    rules: ClaimSources;
    /** Claims of the configuration's `defaultValue`s. */
    defaults: Record<string, unknown>;
    identity?: AuthorizationIdentity;
    credentials?: unknown[];
}

/** Takes the cause of a failed source call. */
export interface ClaimSourceLogger {
    warn(message: string): void;
}

/** The interface of a source call, as recorded. */
type SourceInterface = "claims" | "retrieve" | "verify";

/**
 * Resolves the claims of a credential configuration with claim source rules:
 * per claim, the permitted sources are tried in order until one supplies a
 * value that is recent enough; claims with a `verify` rule are then checked
 * at an authentic source. Each source is called at most once, with every
 * claim it is permitted for, and every call is recorded in the event
 * register as `claim_source.called`, without claim values.
 */
export class ResolveClaimSources {
    constructor(
        private readonly calls: ClaimSourceCalls,
        private readonly events: EventRecorder,
        private readonly logger: ClaimSourceLogger,
        private readonly clock: () => Date = () => new Date(),
    ) {}

    /**
     * @throws CredentialClaimsResolutionError `claims_unavailable` when a
     * claim with `onMissing: fail` (or an unverified one with
     * `onUnverified: fail`) has no value
     * @throws SubjectBindingRejected when the holder binding of an authentic
     * source refuses the person who authorised
     */
    async execute(
        input: ResolveClaimSourcesInput,
    ): Promise<CredentialClaimsResult> {
        const { rules } = input;
        const answers = new Map<
            string,
            Promise<ClaimSourceAnswer | undefined>
        >();
        const wanted = new Map<string, ClaimPath[]>();
        for (const rule of rules.claims) {
            for (const source of rule.sources) {
                const key = sourceKey(source);
                wanted.set(key, [...(wanted.get(key) ?? []), rule.path]);
            }
        }
        const ask = (source: ClaimSourceRef) => {
            const key = sourceKey(source);
            let answer = answers.get(key);
            if (!answer) {
                answer = this.query(source, wanted.get(key) ?? [], input);
                answers.set(key, answer);
            }
            return answer;
        };

        const values = new Map<ClaimSourceRule, unknown>();
        const missing: string[] = [];
        const pending: string[] = [];
        let held = false;
        // Session IDs the contributing sources' answers carried.
        const answerSessions: Array<string | undefined> = [];
        // The earliest end of validity among the contributing answers.
        let validUntil: Date | undefined;
        for (const rule of rules.claims) {
            const key = claimPathKey(rule.path);
            let found = false;
            for (const source of rule.sources) {
                const answer = await ask(source);
                if (answer?.status === "held") held = true;
                if (answer?.status !== "answered" || !answer.values.has(key))
                    continue;
                if (
                    rule.maxAgeSeconds !== undefined &&
                    !isRecentEnough(
                        answer.retrievedAt,
                        this.clock(),
                        rule.maxAgeSeconds,
                    )
                )
                    continue;
                values.set(rule, answer.values.get(key));
                answerSessions.push(answer.session);
                if (
                    answer.validUntil &&
                    (!validUntil || answer.validUntil < validUntil)
                )
                    validUntil = answer.validUntil;
                found = true;
                break;
            }
            if (found || rule.onMissing === "omit") continue;
            (rule.onMissing === "defer" ? pending : missing).push(
                dottedClaimPath(rule.path),
            );
        }

        // The holder binding of an authentic source deferred the person for
        // review: the deferred completion supplies the claims, so claims the
        // held source did not answer are not missing.
        const heldForReview = () => ({
            deferred: true as const,
            interval: rules.deferInterval ?? DEFAULT_DEFERRED_INTERVAL,
            heldForReview: true,
        });
        if (held) return heldForReview();

        if (missing.length === 0) {
            const outcome = await this.verifyClaims(values, input);
            if (outcome.held) return heldForReview();
            for (const rule of outcome.unverified) {
                (rule.verify?.onUnverified === "defer"
                    ? pending
                    : missing
                ).push(dottedClaimPath(rule.path));
            }
        }

        if (missing.length > 0) {
            throw new CredentialClaimsResolutionError(
                "claims_unavailable",
                `No permitted source supplied a usable value for: ${missing.join(", ")}`,
            );
        }
        if (pending.length > 0) {
            return {
                deferred: true,
                interval: rules.deferInterval ?? DEFAULT_DEFERRED_INTERVAL,
            };
        }

        const claims = structuredClone(input.defaults);
        for (const rule of rules.claims) removeClaim(claims, rule.path);
        for (const [rule, value] of values)
            writeClaim(claims, rule.path, value);
        return {
            deferred: false,
            claims,
            ...(validUntil ? { validUntil } : {}),
            remote: true,
            // Every contributing answer must name this session for the
            // subject-binding check to accept the merged claims.
            session:
                answerSessions.length > 0 &&
                answerSessions.every((id) => id === input.session.id)
                    ? input.session.id
                    : undefined,
        };
    }

    /** One call of a source, recorded; undefined when it failed. */
    private async query(
        source: ClaimSourceRef,
        paths: ClaimPath[],
        input: ResolveClaimSourcesInput,
    ): Promise<ClaimSourceAnswer | undefined> {
        const sourceInterface: SourceInterface =
            source.type === "etsi-119478" ? "retrieve" : "claims";
        let answer: ClaimSourceAnswer;
        try {
            answer = await this.calls.query(source, {
                session: input.session,
                credentialConfigurationId: input.credentialConfigurationId,
                paths,
                identity: input.identity,
                credentials: input.credentials,
            });
        } catch (error) {
            if (isRejection(error)) throw error;
            await this.recordFailure(input, source, sourceInterface, error);
            return undefined;
        }
        if (answer.status === "held") return answer;
        const supplied =
            answer.status === "answered"
                ? paths
                      .filter((path) => answer.values.has(claimPathKey(path)))
                      .map(dottedClaimPath)
                : [];
        await this.record(input, {
            source,
            sourceInterface,
            status: answer.status,
            retrievedAt:
                answer.status === "answered"
                    ? answer.retrievedAt.toISOString()
                    : null,
            claims: supplied,
            raw: answer.raw,
            attestedBy:
                answer.status === "answered" ? answer.attestedBy : undefined,
        });
        return answer;
    }

    /**
     * Sends each verifying source one I2 Verify request with every claim it
     * checks; takes the authentic source's value on MatchWithVariation where
     * configured. Returns the rules whose value was not verified.
     */
    private async verifyClaims(
        values: Map<ClaimSourceRule, unknown>,
        input: ResolveClaimSourcesInput,
    ): Promise<{ unverified: ClaimSourceRule[]; held: boolean }> {
        const bySource = new Map<string, ClaimSourceRule[]>();
        for (const rule of values.keys()) {
            if (!rule.verify) continue;
            bySource.set(rule.verify.source, [
                ...(bySource.get(rule.verify.source) ?? []),
                rule,
            ]);
        }
        const unverified: ClaimSourceRule[] = [];
        let held = false;
        for (const [sourceId, rules] of bySource) {
            const source = { type: "etsi-119478" as const, id: sourceId };
            const objects = rules.filter((rule) =>
                isJsonObject(values.get(rule)),
            );
            unverified.push(...rules.filter((rule) => !objects.includes(rule)));
            if (objects.length === 0) continue;
            const checked = objects.map((rule) => dottedClaimPath(rule.path));
            let answer: Awaited<ReturnType<ClaimSourceCalls["verify"]>>;
            try {
                answer = await this.calls.verify(
                    sourceId,
                    {
                        session: input.session,
                        credentialConfigurationId:
                            input.credentialConfigurationId,
                        identity: input.identity,
                        credentials: input.credentials,
                    },
                    objects.map((rule) => ({
                        attributeIdentifier:
                            rule.verify?.attributeIdentifier ?? "",
                        attributeValue: values.get(rule) as Record<
                            string,
                            unknown
                        >,
                    })),
                );
            } catch (error) {
                if (isRejection(error)) throw error;
                await this.recordFailure(
                    input,
                    source,
                    "verify",
                    error,
                    checked,
                );
                unverified.push(...objects);
                continue;
            }
            if (answer.status === "held") {
                held = true;
                continue;
            }
            const results: Record<string, string> = {};
            for (const rule of objects) {
                const outcome = answer.results.find(
                    (result) =>
                        result.attributeIdentifier ===
                        rule.verify?.attributeIdentifier,
                );
                const result = outcome?.attributeVerificationResult;
                results[dottedClaimPath(rule.path)] = result ?? "none";
                // Match and MatchWithVariation carry attributeValue
                // (REQ-ASIP-6.1.1.2-04-01); an answer without it is not
                // taken as verified.
                if (
                    !result ||
                    !VERIFIED_RESULTS.has(result) ||
                    !outcome?.attributeValue
                ) {
                    unverified.push(rule);
                    continue;
                }
                if (
                    result === MATCH_WITH_VARIATION &&
                    rule.verify?.useAuthenticSourceValue !== false
                )
                    values.set(rule, outcome.attributeValue);
            }
            await this.record(input, {
                source,
                sourceInterface: "verify",
                status: "answered",
                retrievedAt: this.clock().toISOString(),
                claims: checked,
                results,
                raw: answer.raw,
                attestedBy: answer.attestedBy,
            });
        }
        return { unverified, held };
    }

    private async record(
        input: ResolveClaimSourcesInput,
        call: {
            source: ClaimSourceRef;
            sourceInterface: SourceInterface;
            status: "answered" | "deferred";
            retrievedAt: string | null;
            claims: string[];
            results?: Record<string, string>;
            raw: unknown;
            attestedBy?: ClaimSourceAttestation;
        },
    ): Promise<void> {
        const { session } = input;
        await this.events.record({
            tenantId: session.tenantId,
            type: "claim_source.called",
            sessionId: session.id,
            reference: session.reference ?? null,
            details: {
                credentialConfigurationId: input.credentialConfigurationId,
                sourceType: call.source.type,
                sourceId: call.source.id,
                interface: call.sourceInterface,
                status: call.status,
                retrievedAt: call.retrievedAt,
                claims: call.claims,
                results: call.results ?? null,
                attestedBy: call.attestedBy ?? null,
                answerDigest: await this.events.keyedDigest(
                    session.tenantId,
                    call.raw ?? null,
                ),
            },
        });
    }

    private async recordFailure(
        input: ResolveClaimSourcesInput,
        source: ClaimSourceRef,
        sourceInterface: SourceInterface,
        error: unknown,
        claims: string[] = [],
    ): Promise<void> {
        const { session } = input;
        const cause = error instanceof Error ? error.message : String(error);
        // The issuance can go on without the source, so no other line names
        // the session with the cause.
        this.logger.warn(
            `[${session.tenantId}] Claim source ${source.type} '${source.id}' (${sourceInterface}) failed: sessionId=${session.id}, credentialConfigurationId=${input.credentialConfigurationId}, error=${JSON.stringify(cause)}`,
        );
        await this.events.recordQuietly({
            tenantId: session.tenantId,
            type: "claim_source.called",
            outcome: "failure",
            sessionId: session.id,
            reference: session.reference ?? null,
            reason: EVENT_REASONS.claimSourceFailed,
            diagnosis: cause,
            details: {
                credentialConfigurationId: input.credentialConfigurationId,
                sourceType: source.type,
                sourceId: source.id,
                interface: sourceInterface,
                status: "failed",
                retrievedAt: null,
                claims,
                results: null,
                attestedBy: null,
                answerDigest: null,
            },
        });
    }
}

function sourceKey(source: ClaimSourceRef): string {
    return `${source.type}\u0000${source.id}`;
}

/**
 * Errors that end the request instead of counting the source as
 * unavailable: the holder binding refused the person, or an answer named
 * another session.
 */
function isRejection(error: unknown): boolean {
    return (
        error instanceof SubjectBindingRejected ||
        error instanceof SubjectBindingSessionMismatch
    );
}

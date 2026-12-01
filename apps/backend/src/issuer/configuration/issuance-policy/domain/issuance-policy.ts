/** How credentials under a policy are issued. */
export const ISSUANCE_MODES = [
    "immediate",
    "deferred",
    "deferred-with-approval",
] as const;

export type IssuanceMode = (typeof ISSUANCE_MODES)[number];

/**
 * The claim (SD-JWT VC) or data element (mDOC, in
 * {@link MDOC_POLICY_NAMESPACE}) that carries the policy OID in every
 * credential issued under a policy. An EUDIPLO name: no specification defines
 * a claim for it.
 */
export const CREDENTIAL_POLICY_OID_CLAIM = "credential_policy_oid";

/**
 * The mDOC namespace of {@link CREDENTIAL_POLICY_OID_CLAIM}: EUDIPLO's own,
 * since the document type's namespace (such as `org.iso.18013.5.1`) holds
 * only the data elements its specification defines.
 */
export const MDOC_POLICY_NAMESPACE = "dev.eudiplo.policy.1";

/** Declarative rules of an issuance policy; an absent rule restricts nothing. */
export interface IssuancePolicyRules {
    requiredPresentationConfigId?: string;
    walletAttestationRequired?: boolean;
    acceptedWalletProviderTrustListIds?: string[];
    keyAttestationRequired?: boolean;
    acceptedKeyStorageLevels?: string[];
    maxCredentialLifetimeSeconds?: number;
    statusManagementRequired?: boolean;
    issuanceMode?: IssuanceMode;
}

/** The current version of a tenant's issuance policy. */
export interface IssuancePolicyData {
    id: string;
    tenantId: string;
    oid: string;
    description?: string | null;
    rules: IssuancePolicyRules;
    /** Starts at 1 and increases with every change of `oid` or `rules`. */
    version: number;
}

/** One version of an issuance policy as it was stored. */
export interface IssuancePolicyVersionData {
    tenantId: string;
    policyId: string;
    version: number;
    oid: string;
    description?: string | null;
    rules: IssuancePolicyRules;
    createdAt: Date;
}

/** A rule of a policy that a configuration does not meet. */
export interface IssuancePolicyViolation {
    /** The rule, or `oid` for the claim that carries the policy OID. */
    rule: keyof IssuancePolicyRules | "oid";
    message: string;
}

/** The credential configuration settings a policy restricts. */
export interface PolicyCredentialSettings {
    lifeTime?: number | null;
    statusManagement?: boolean | null;
    attributeProviderId?: string | null;
    iaeActions?:
        | readonly { type: string; presentationConfigId?: string }[]
        | null;
    config?: {
        keyAttestationsRequired?: { key_storage?: string[] } | null;
    } | null;
    fields?: readonly unknown[] | null;
}

interface WalletProviderTrustListReference {
    trustListId?: string;
    url?: string;
}

interface PolicyAuthorizationServerSettings {
    type: string;
    id: string;
    enabled?: boolean;
    walletAttestationRequired?: boolean | null;
    walletProviderTrustLists?: WalletProviderTrustListReference[] | null;
}

/** The issuance configuration settings a policy restricts. */
export interface PolicyIssuanceSettings {
    walletAttestationRequired?: boolean | null;
    walletProviderTrustLists?: WalletProviderTrustListReference[] | null;
    authorizationServers?: readonly PolicyAuthorizationServerSettings[] | null;
}

/**
 * The rules of `rules` that a credential configuration does not meet. Rules
 * that concern the issuance configuration are checked by
 * {@link issuanceConfigViolations}.
 */
export function credentialConfigViolations(
    rules: IssuancePolicyRules,
    config: PolicyCredentialSettings,
): IssuancePolicyViolation[] {
    const violations: IssuancePolicyViolation[] = [];
    const max = rules.maxCredentialLifetimeSeconds;
    if (max !== undefined) {
        if (config.lifeTime == null) {
            violations.push({
                rule: "maxCredentialLifetimeSeconds",
                message: `lifeTime must be set to at most ${max} seconds, but is not set`,
            });
        } else if (config.lifeTime > max) {
            violations.push({
                rule: "maxCredentialLifetimeSeconds",
                message: `lifeTime must be at most ${max} seconds, but is ${config.lifeTime}`,
            });
        }
    }
    if (rules.statusManagementRequired && config.statusManagement !== true) {
        violations.push({
            rule: "statusManagementRequired",
            message: "statusManagement must be true",
        });
    }
    const keyAttestations = config.config?.keyAttestationsRequired;
    if (rules.keyAttestationRequired && !keyAttestations) {
        violations.push({
            rule: "keyAttestationRequired",
            message: "config.keyAttestationsRequired must be set",
        });
    }
    const levels = rules.acceptedKeyStorageLevels;
    if (levels) {
        const required = keyAttestations?.key_storage ?? [];
        const other = required.filter((level) => !levels.includes(level));
        if (required.length === 0) {
            violations.push({
                rule: "acceptedKeyStorageLevels",
                message: `config.keyAttestationsRequired.key_storage must name one or more of ${levels.join(", ")}`,
            });
        } else if (other.length > 0) {
            violations.push({
                rule: "acceptedKeyStorageLevels",
                message: `config.keyAttestationsRequired.key_storage names ${other.join(", ")}, which the policy does not accept (accepted: ${levels.join(", ")})`,
            });
        }
    }
    const presentation = rules.requiredPresentationConfigId;
    if (
        presentation !== undefined &&
        !(config.iaeActions ?? []).some(
            (action) =>
                action.type === "openid4vp_presentation" &&
                action.presentationConfigId === presentation,
        )
    ) {
        violations.push({
            rule: "requiredPresentationConfigId",
            message: `iaeActions must contain an openid4vp_presentation step with presentationConfigId "${presentation}"`,
        });
    }
    if (rules.issuanceMode === "deferred" && !config.attributeProviderId) {
        violations.push({
            rule: "issuanceMode",
            message:
                "issuanceMode deferred needs an attributeProviderId: only an attribute provider defers issuance",
        });
    }
    if (rules.issuanceMode === "deferred-with-approval") {
        violations.push({
            rule: "issuanceMode",
            message:
                "issuanceMode deferred-with-approval needs an approval step, which this version of EUDIPLO does not have yet",
        });
    }
    if (
        (config.fields ?? []).some((field) => {
            const { path, namespace } =
                (field as { path?: unknown; namespace?: unknown } | null) ?? {};
            return (
                namespace === MDOC_POLICY_NAMESPACE ||
                (Array.isArray(path) &&
                    (path[0] === MDOC_POLICY_NAMESPACE ||
                        (path.length === 1 &&
                            path[0] === CREDENTIAL_POLICY_OID_CLAIM)))
            );
        })
    ) {
        violations.push({
            rule: "oid",
            message: `fields may not define ${CREDENTIAL_POLICY_OID_CLAIM} or use the namespace ${MDOC_POLICY_NAMESPACE}: EUDIPLO adds the policy OID itself`,
        });
    }
    return violations;
}

/**
 * The rules of `rules` that an issuance configuration does not meet: the
 * wallet attestation rules, checked at the issuance level and at every
 * enabled authorization server. Without a stored configuration (null), the
 * defaults are checked.
 */
export function issuanceConfigViolations(
    rules: IssuancePolicyRules,
    issuance: PolicyIssuanceSettings | null | undefined,
): IssuancePolicyViolation[] {
    const accepted = rules.acceptedWalletProviderTrustListIds;
    if (!rules.walletAttestationRequired && !accepted) {
        return [];
    }
    // A tenant without a stored issuance configuration issues with the
    // defaults, which require no wallet attestation.
    issuance ??= {};
    const violations: IssuancePolicyViolation[] = [];
    const servers = (issuance.authorizationServers ?? []).filter(
        (server) => server.enabled !== false,
    );
    const external = servers.filter((server) => server.type === "external");
    const managed = servers.filter((server) => server.type !== "external");
    const levels: {
        where: string;
        required: boolean;
        trustLists: WalletProviderTrustListReference[];
    }[] = [
        {
            where: "the issuance configuration",
            required: issuance.walletAttestationRequired ?? false,
            trustLists: issuance.walletProviderTrustLists ?? [],
        },
        ...managed.map((server) => ({
            where: `authorization server "${server.id}"`,
            required:
                server.walletAttestationRequired ??
                issuance.walletAttestationRequired ??
                false,
            trustLists:
                server.walletProviderTrustLists ??
                issuance.walletProviderTrustLists ??
                [],
        })),
    ];
    for (const rule of [
        ...(rules.walletAttestationRequired
            ? (["walletAttestationRequired"] as const)
            : []),
        ...(accepted ? (["acceptedWalletProviderTrustListIds"] as const) : []),
    ]) {
        if (external.length > 0) {
            violations.push({
                rule,
                message: `external authorization server${external.length > 1 ? "s" : ""} ${external.map((server) => `"${server.id}"`).join(", ")} cannot be held to it: disable ${external.length > 1 ? "them" : "it"}`,
            });
        }
    }
    for (const level of levels) {
        if (rules.walletAttestationRequired && !level.required) {
            violations.push({
                rule: "walletAttestationRequired",
                message: `${level.where} must set walletAttestationRequired to true`,
            });
        }
        if (accepted) {
            const other = level.trustLists.filter(
                (ref) =>
                    !ref.trustListId || !accepted.includes(ref.trustListId),
            );
            if (level.trustLists.length === 0) {
                violations.push({
                    rule: "acceptedWalletProviderTrustListIds",
                    message: `${level.where} must name wallet provider trust lists among ${accepted.join(", ")}`,
                });
            } else if (other.length > 0) {
                violations.push({
                    rule: "acceptedWalletProviderTrustListIds",
                    message: `${level.where} names wallet provider trust lists the policy does not accept (${other.map((ref) => ref.trustListId ?? ref.url ?? "?").join(", ")}; accepted: ${accepted.join(", ")})`,
                });
            }
        }
    }
    return violations;
}

/** Why a credential request is refused under a policy. */
export type IssuanceRequestRefusal =
    | "immediate-issuance-required"
    | "presentation-required";

/**
 * Why a credential request is refused under `rules`, if it is: a deferred
 * issuance under `issuanceMode: immediate`, or a session that did not
 * complete the required presentation.
 */
export function issuanceRequestRefusal(
    rules: Pick<
        IssuancePolicyRules,
        "issuanceMode" | "requiredPresentationConfigId"
    >,
    request: {
        deferred: boolean;
        completedPresentationConfigIds?: readonly string[] | null;
    },
): IssuanceRequestRefusal | undefined {
    if (rules.issuanceMode === "immediate" && request.deferred) {
        return "immediate-issuance-required";
    }
    const presentation = rules.requiredPresentationConfigId;
    if (
        presentation !== undefined &&
        !request.completedPresentationConfigIds?.includes(presentation)
    ) {
        return "presentation-required";
    }
    return undefined;
}

/** Why a configuration is rejected, naming each rule it does not meet. */
export function issuancePolicyViolationMessage(
    subject: string,
    policyId: string,
    violations: readonly IssuancePolicyViolation[],
): string {
    return `${subject} contradicts issuance policy "${policyId}": ${violations
        .map((violation) => `${violation.rule}: ${violation.message}`)
        .join("; ")}.`;
}

/** JSON with sorted keys, so that key order does not count as a change. */
function canonical(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
    if (value && typeof value === "object") {
        return `{${Object.entries(value as Record<string, unknown>)
            .filter(([, item]) => item !== undefined)
            .sort(([left], [right]) => left.localeCompare(right))
            .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
            .join(",")}}`;
    }
    return JSON.stringify(value);
}

/**
 * Whether a change makes a new version: the OID or a rule changed. A new
 * description alone keeps the version.
 */
export function issuancePolicyVersionChanged(
    before: Pick<IssuancePolicyData, "oid" | "rules">,
    after: Pick<IssuancePolicyData, "oid" | "rules">,
): boolean {
    return (
        before.oid !== after.oid ||
        canonical(before.rules) !== canonical(after.rules)
    );
}

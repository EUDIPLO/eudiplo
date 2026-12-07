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
    approval?: { fourEyes?: boolean | null } | null;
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

type Violation = IssuancePolicyViolation | undefined;

function lifetimeViolation(
    rules: IssuancePolicyRules,
    config: PolicyCredentialSettings,
): Violation {
    const max = rules.maxCredentialLifetimeSeconds;
    if (max === undefined) return undefined;
    if (config.lifeTime == null) {
        return {
            rule: "maxCredentialLifetimeSeconds",
            message: `lifeTime must be set to at most ${max} seconds, but is not set`,
        };
    }
    if (config.lifeTime > max) {
        return {
            rule: "maxCredentialLifetimeSeconds",
            message: `lifeTime must be at most ${max} seconds, but is ${config.lifeTime}`,
        };
    }
    return undefined;
}

function statusManagementViolation(
    rules: IssuancePolicyRules,
    config: PolicyCredentialSettings,
): Violation {
    return rules.statusManagementRequired && config.statusManagement !== true
        ? {
              rule: "statusManagementRequired",
              message: "statusManagement must be true",
          }
        : undefined;
}

function keyAttestationViolation(
    rules: IssuancePolicyRules,
    config: PolicyCredentialSettings,
): Violation {
    return rules.keyAttestationRequired &&
        !config.config?.keyAttestationsRequired
        ? {
              rule: "keyAttestationRequired",
              message: "config.keyAttestationsRequired must be set",
          }
        : undefined;
}

function keyStorageViolation(
    rules: IssuancePolicyRules,
    config: PolicyCredentialSettings,
): Violation {
    const levels = rules.acceptedKeyStorageLevels;
    if (!levels) return undefined;
    const accepted = levels.join(", ");
    const required = config.config?.keyAttestationsRequired?.key_storage ?? [];
    if (required.length === 0) {
        return {
            rule: "acceptedKeyStorageLevels",
            message: `config.keyAttestationsRequired.key_storage must name one or more of ${accepted}`,
        };
    }
    const other = required.filter((level) => !levels.includes(level));
    if (other.length > 0) {
        return {
            rule: "acceptedKeyStorageLevels",
            message: `config.keyAttestationsRequired.key_storage names ${other.join(", ")}, which the policy does not accept (accepted: ${accepted})`,
        };
    }
    return undefined;
}

function presentationViolation(
    rules: IssuancePolicyRules,
    config: PolicyCredentialSettings,
): Violation {
    const presentation = rules.requiredPresentationConfigId;
    if (presentation === undefined) return undefined;
    const listed = (config.iaeActions ?? []).some(
        (action) =>
            action.type === "openid4vp_presentation" &&
            action.presentationConfigId === presentation,
    );
    return listed
        ? undefined
        : {
              rule: "requiredPresentationConfigId",
              message: `iaeActions must contain an openid4vp_presentation step with presentationConfigId "${presentation}"`,
          };
}

function issuanceModeViolation(
    rules: IssuancePolicyRules,
    config: PolicyCredentialSettings,
): Violation {
    if (rules.issuanceMode === "deferred" && !config.attributeProviderId) {
        return {
            rule: "issuanceMode",
            message:
                "issuanceMode deferred needs an attributeProviderId: the attribute provider's answer defers issuance",
        };
    }
    if (rules.issuanceMode === "deferred-with-approval" && !config.approval) {
        return {
            rule: "issuanceMode",
            message:
                "issuanceMode deferred-with-approval needs approval: every credential waits for a person with issuance:approve",
        };
    }
    if (rules.issuanceMode === "immediate" && config.approval) {
        return {
            rule: "issuanceMode",
            message:
                "issuanceMode immediate does not allow approval, which defers every credential",
        };
    }
    return undefined;
}

/** Whether a claim field would carry, or sit next to, the policy OID. */
function definesPolicyOid(field: unknown): boolean {
    const { path, namespace } =
        (field as { path?: unknown; namespace?: unknown } | null) ?? {};
    if (namespace === MDOC_POLICY_NAMESPACE) return true;
    if (!Array.isArray(path)) return false;
    return (
        path[0] === MDOC_POLICY_NAMESPACE ||
        (path.length === 1 && path[0] === CREDENTIAL_POLICY_OID_CLAIM)
    );
}

function policyOidFieldViolation(
    _rules: IssuancePolicyRules,
    config: PolicyCredentialSettings,
): Violation {
    return (config.fields ?? []).some(definesPolicyOid)
        ? {
              rule: "oid",
              message: `fields may not define ${CREDENTIAL_POLICY_OID_CLAIM} or use the namespace ${MDOC_POLICY_NAMESPACE}: EUDIPLO adds the policy OID itself`,
          }
        : undefined;
}

const CREDENTIAL_CONFIG_CHECKS = [
    lifetimeViolation,
    statusManagementViolation,
    keyAttestationViolation,
    keyStorageViolation,
    presentationViolation,
    issuanceModeViolation,
    policyOidFieldViolation,
];

/**
 * The rules of `rules` that a credential configuration does not meet. Rules
 * that concern the issuance configuration are checked by
 * {@link issuanceConfigViolations}.
 */
export function credentialConfigViolations(
    rules: IssuancePolicyRules,
    config: PolicyCredentialSettings,
): IssuancePolicyViolation[] {
    return CREDENTIAL_CONFIG_CHECKS.map((check) => check(rules, config)).filter(
        (violation): violation is IssuancePolicyViolation => !!violation,
    );
}

/** One place where the issuance configuration resolves wallet attestation. */
interface WalletAttestationLevel {
    where: string;
    required: boolean;
    trustLists: WalletProviderTrustListReference[];
}

/**
 * The issuance level and every enabled managed authorization server, with
 * the values that apply there (`resolveWalletAttestationPolicy`).
 */
function walletAttestationLevels(
    issuance: PolicyIssuanceSettings,
    managed: readonly PolicyAuthorizationServerSettings[],
): WalletAttestationLevel[] {
    const issuanceLevel: WalletAttestationLevel = {
        where: "the issuance configuration",
        required: issuance.walletAttestationRequired ?? false,
        trustLists: issuance.walletProviderTrustLists ?? [],
    };
    return [
        issuanceLevel,
        ...managed.map((server) => ({
            where: `authorization server "${server.id}"`,
            required:
                server.walletAttestationRequired ?? issuanceLevel.required,
            trustLists:
                server.walletProviderTrustLists ?? issuanceLevel.trustLists,
        })),
    ];
}

function externalServersViolation(
    rule: IssuancePolicyViolation["rule"],
    external: readonly PolicyAuthorizationServerSettings[],
): IssuancePolicyViolation {
    const several = external.length > 1;
    const names = external.map((server) => JSON.stringify(server.id));
    return {
        rule,
        message: `external authorization server${several ? "s" : ""} ${names.join(", ")} cannot be held to it: disable ${several ? "them" : "it"}`,
    };
}

function trustListViolation(
    level: WalletAttestationLevel,
    accepted: readonly string[],
): Violation {
    const acceptedText = accepted.join(", ");
    if (level.trustLists.length === 0) {
        return {
            rule: "acceptedWalletProviderTrustListIds",
            message: `${level.where} must name wallet provider trust lists among ${acceptedText}`,
        };
    }
    const other = level.trustLists
        .filter(
            (ref) => !ref.trustListId || !accepted.includes(ref.trustListId),
        )
        .map((ref) => ref.trustListId ?? ref.url ?? "?");
    if (other.length > 0) {
        return {
            rule: "acceptedWalletProviderTrustListIds",
            message: `${level.where} names wallet provider trust lists the policy does not accept (${other.join(", ")}; accepted: ${acceptedText})`,
        };
    }
    return undefined;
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
    const walletRules: IssuancePolicyViolation["rule"][] = [];
    if (rules.walletAttestationRequired) {
        walletRules.push("walletAttestationRequired");
    }
    if (accepted) walletRules.push("acceptedWalletProviderTrustListIds");
    if (walletRules.length === 0) return [];
    // A tenant without a stored issuance configuration issues with the
    // defaults, which require no wallet attestation.
    const settings = issuance ?? {};
    const servers = (settings.authorizationServers ?? []).filter(
        (server) => server.enabled !== false,
    );
    const external = servers.filter((server) => server.type === "external");
    const managed = servers.filter((server) => server.type !== "external");
    const violations: Violation[] =
        external.length > 0
            ? walletRules.map((rule) =>
                  externalServersViolation(rule, external),
              )
            : [];
    for (const level of walletAttestationLevels(settings, managed)) {
        if (rules.walletAttestationRequired && !level.required) {
            violations.push({
                rule: "walletAttestationRequired",
                message: `${level.where} must set walletAttestationRequired to true`,
            });
        }
        if (accepted) violations.push(trustListViolation(level, accepted));
    }
    return violations.filter(
        (violation): violation is IssuancePolicyViolation => !!violation,
    );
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

import { BadRequestException, Inject, Injectable } from "@nestjs/common";
import type { AuditLogRequestMeta } from "../../../audit-log/audit-log.service.js";
import { AuditLogService } from "../../../audit-log/audit-log.service.js";
import {
    getChangedFields,
    resolveAuditActor,
} from "../../../audit-log/audit-log-context.util.js";
import type { TokenPayload } from "../../../auth/token.decorator.js";
import { ResourceIdTaken } from "../../../shared/domain/conflict-error.js";
import {
    credentialConfigViolations,
    type IssuancePolicyData,
    type IssuancePolicyRules,
    type IssuancePolicyViolation,
    issuanceConfigViolations,
    issuancePolicyVersionChanged,
    issuancePolicyViolationMessage,
    type PolicyCredentialSettings,
    type PolicyIssuanceSettings,
} from "./domain/issuance-policy.js";
import {
    IssuancePolicyInUse,
    IssuancePolicyNotFound,
    IssuancePolicyVersionNotFound,
} from "./domain/issuance-policy-errors.js";
import {
    ISSUANCE_POLICY_REPOSITORY,
    type IssuancePolicyRepository,
} from "./ports/issuance-policy.repository.js";
import {
    ISSUANCE_POLICY_SUBJECTS,
    type IssuancePolicySubjects,
} from "./ports/issuance-policy-subjects.js";
import type {
    CreateIssuancePolicy,
    UpdateIssuancePolicy,
} from "./schemas/issuance-policy.schema.js";

/** Options of a change to an issuance policy. */
export interface IssuancePolicyChangeOptions {
    /**
     * Refuse a change that the stored credential configurations or the
     * issuance configuration contradict, and a delete while credential
     * configurations reference the policy (default). A configuration import
     * turns it off: its plan checks the configurations that survive the
     * import, which it may rewrite in a later step.
     */
    checkReferences?: boolean;
}

/**
 * Manages a tenant's issuance policies. A change of the OID or the rules
 * stores a new version; every version stays readable, also after the policy
 * was deleted. Configurations that contradict a policy they are bound to are
 * refused, whichever side changes.
 */
@Injectable()
export class IssuancePolicyService {
    constructor(
        @Inject(ISSUANCE_POLICY_REPOSITORY)
        private readonly repo: IssuancePolicyRepository,
        @Inject(ISSUANCE_POLICY_SUBJECTS)
        private readonly subjects: IssuancePolicySubjects,
        private readonly auditLog: AuditLogService,
    ) {}

    getAll(tenantId: string) {
        return this.repo.listForTenant(tenantId);
    }

    async getById(tenantId: string, id: string) {
        const policy = await this.repo.findForTenant(tenantId, id);
        if (!policy) throw new IssuancePolicyNotFound(id);
        return policy;
    }

    /** The current version, or null when the tenant has no such policy. */
    find(tenantId: string, id: string) {
        return this.repo.findForTenant(tenantId, id);
    }

    /**
     * Every stored version, oldest first; also those of a deleted policy.
     * @throws IssuancePolicyNotFound when the ID never had a version.
     */
    async getVersions(tenantId: string, id: string) {
        const versions = await this.repo.listVersions(tenantId, id);
        if (versions.length === 0) throw new IssuancePolicyNotFound(id);
        return versions;
    }

    async getVersion(tenantId: string, id: string, version: number) {
        const found = await this.repo.findVersion(tenantId, id, version);
        if (!found) throw new IssuancePolicyVersionNotFound(id, version);
        return found;
    }

    async create(
        tenantId: string,
        dto: CreateIssuancePolicy,
        actorToken?: TokenPayload,
        requestMeta?: AuditLogRequestMeta,
        { checkReferences = true }: IssuancePolicyChangeOptions = {},
    ) {
        if (await this.repo.existsForTenant(tenantId, dto.id)) {
            throw new ResourceIdTaken("Issuance policy", dto.id);
        }
        if (checkReferences) {
            await this.assertReferencesMeet(tenantId, dto.id, dto.rules);
        }
        // A policy ID that was deleted continues its version numbers, so a
        // version that sessions recorded keeps naming the same rules.
        const version = (await this.repo.latestVersion(tenantId, dto.id)) + 1;
        const saved = await this.repo.create({
            id: dto.id,
            tenantId,
            oid: dto.oid,
            description: dto.description ?? null,
            rules: dto.rules,
            version,
        });
        if (actorToken) {
            await this.auditLog.record({
                tenantId,
                actionType: "issuance_policy_created",
                actor: resolveAuditActor(actorToken),
                changedFields: getChangedFields(undefined, forLog(saved)),
                after: forLog(saved),
                requestMeta,
            });
        }
        return saved;
    }

    async update(
        tenantId: string,
        id: string,
        dto: UpdateIssuancePolicy,
        actorToken?: TokenPayload,
        requestMeta?: AuditLogRequestMeta,
        { checkReferences = true }: IssuancePolicyChangeOptions = {},
    ) {
        const existing = await this.getById(tenantId, id);
        const next: IssuancePolicyData = {
            ...existing,
            oid: dto.oid ?? existing.oid,
            description:
                dto.description !== undefined
                    ? dto.description
                    : existing.description,
            rules: dto.rules ?? existing.rules,
        };
        const newVersion = issuancePolicyVersionChanged(existing, next);
        if (newVersion && checkReferences) {
            await this.assertReferencesMeet(tenantId, id, next.rules);
        }
        const saved = await this.repo.save(
            {
                ...next,
                version: newVersion ? existing.version + 1 : existing.version,
            },
            newVersion,
        );
        if (actorToken) {
            await this.auditLog.record({
                tenantId,
                actionType: "issuance_policy_updated",
                actor: resolveAuditActor(actorToken),
                changedFields: getChangedFields(
                    forLog(existing),
                    forLog(saved),
                ),
                before: forLog(existing),
                after: forLog(saved),
                requestMeta,
            });
        }
        return saved;
    }

    async delete(
        tenantId: string,
        id: string,
        actorToken?: TokenPayload,
        requestMeta?: AuditLogRequestMeta,
        { checkReferences = true }: IssuancePolicyChangeOptions = {},
    ) {
        const existing = await this.getById(tenantId, id);
        if (checkReferences) {
            const referencing = await this.subjects.credentialConfigs(
                tenantId,
                id,
            );
            if (referencing.length > 0) {
                throw new IssuancePolicyInUse(
                    id,
                    referencing.map((config) => config.id),
                );
            }
        }
        await this.repo.deleteForTenant(tenantId, id);
        if (actorToken) {
            await this.auditLog.record({
                tenantId,
                actionType: "issuance_policy_deleted",
                actor: resolveAuditActor(actorToken),
                before: forLog(existing),
                requestMeta,
            });
        }
    }

    /**
     * Refuses a credential configuration that references a policy the
     * tenant does not have, or that contradicts it or whose policy the
     * issuance configuration contradicts (HTTP 400, naming each rule).
     * @param id - The configuration's ID, for the message.
     */
    async assertCredentialConfigMeetsPolicy(
        tenantId: string,
        id: string,
        config: PolicyCredentialSettings & { policyId?: string | null },
    ): Promise<void> {
        if (!config.policyId) return;
        const policy = await this.repo.findForTenant(tenantId, config.policyId);
        if (!policy) {
            throw new BadRequestException(
                `Issuance policy '${config.policyId}' does not exist. Create it before referencing it in policyId.`,
            );
        }
        const violations = [
            ...credentialConfigViolations(policy.rules, config),
            ...issuanceConfigViolations(
                policy.rules,
                await this.subjects.issuanceConfig(tenantId),
            ),
        ];
        if (violations.length > 0) {
            throw violationError(
                `Credential configuration "${id}"`,
                policy.id,
                violations,
            );
        }
    }

    /**
     * Refuses an issuance configuration that contradicts a policy that a
     * credential configuration of the tenant references (HTTP 400).
     */
    async assertIssuanceConfigMeetsPolicies(
        tenantId: string,
        issuance: PolicyIssuanceSettings,
    ): Promise<void> {
        const policyIds = [
            ...new Set(
                (await this.subjects.credentialConfigs(tenantId)).map(
                    (config) => config.policyId,
                ),
            ),
        ];
        const policies = await Promise.all(
            policyIds.map((policyId) =>
                this.repo.findForTenant(tenantId, policyId),
            ),
        );
        for (const policy of policies) {
            if (!policy) continue;
            const policyId = policy.id;
            const violations = issuanceConfigViolations(policy.rules, issuance);
            if (violations.length > 0) {
                throw violationError(
                    "The issuance configuration",
                    policyId,
                    violations,
                );
            }
        }
    }

    /**
     * Refuses rules that a credential configuration referencing the policy,
     * or the issuance configuration, contradicts.
     */
    private async assertReferencesMeet(
        tenantId: string,
        policyId: string,
        rules: IssuancePolicyRules,
    ): Promise<void> {
        const issuanceViolations = issuanceConfigViolations(
            rules,
            await this.subjects.issuanceConfig(tenantId),
        );
        const configs = await this.subjects.credentialConfigs(
            tenantId,
            policyId,
        );
        if (configs.length > 0 && issuanceViolations.length > 0) {
            throw violationError(
                "The issuance configuration",
                policyId,
                issuanceViolations,
            );
        }
        for (const config of configs) {
            const violations = credentialConfigViolations(rules, config);
            if (violations.length > 0) {
                throw violationError(
                    `Credential configuration "${config.id}"`,
                    policyId,
                    violations,
                );
            }
        }
    }
}

function violationError(
    subject: string,
    policyId: string,
    violations: IssuancePolicyViolation[],
): BadRequestException {
    return new BadRequestException(
        issuancePolicyViolationMessage(subject, policyId, violations),
    );
}

function forLog(policy: IssuancePolicyData): Record<string, unknown> {
    return {
        id: policy.id,
        oid: policy.oid,
        description: policy.description,
        rules: policy.rules,
        version: policy.version,
    };
}

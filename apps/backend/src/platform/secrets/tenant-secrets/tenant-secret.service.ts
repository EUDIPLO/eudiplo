import { createHash, timingSafeEqual } from "node:crypto";
import {
    invalidDestinationsMessage,
    readDestinations,
} from "@eudiplo/config-format/secret-destinations.js";
import {
    BadRequestException,
    Inject,
    Injectable,
    NotFoundException,
} from "@nestjs/common";
import type { AuditLogRequestMeta } from "../../../audit-log/audit-log.service.js";
import { AuditLogService } from "../../../audit-log/audit-log.service.js";
import {
    getChangedFields,
    resolveAuditActor,
} from "../../../audit-log/audit-log-context.util.js";
import type { TokenPayload } from "../../../auth/token.decorator.js";
import {
    SECRET_REFERENCES,
    type SecretReferences,
} from "../application/secret-references.js";
import {
    SecretReferenceInvalidError,
    SecretReferenceRefusedError,
} from "../domain/secret-errors.js";
import { secretSourceIdentity } from "../domain/secret-identity.js";
import { SECRET_USAGE, type SecretUsage } from "./application/secret-usage.js";
import type { SecretUser, StoredSecretField } from "./domain/secret-user.js";
import {
    sourceNamedMessage,
    sourceReference,
    type TenantSecret,
    TenantSecretInUse,
    type TenantSecretSource,
    type TenantSecretSpec,
    widens,
} from "./domain/tenant-secret.js";
import {
    TENANT_SECRET_REPOSITORY,
    type TenantSecretRepository,
} from "./ports/tenant-secret.repository.js";
import type {
    CreateSecret,
    UpdateSecret,
} from "./schemas/tenant-secret.schema.js";

/** How a create or replace that an import makes is checked. */
export interface SecretWriteOptions {
    /**
     * Whether the import rewrites the resource that holds a stored field:
     * that field is then judged by its new content, which the import's plan
     * checked, instead of what is stored.
     */
    rewrites?: (field: StoredSecretField) => boolean;
}

/**
 * The secrets a tenant defines: where each value comes from, which fields
 * may use it and where it may be sent. A value goes in and is never given
 * out by this service.
 */
@Injectable()
export class TenantSecretService {
    constructor(
        @Inject(TENANT_SECRET_REPOSITORY)
        private readonly repo: TenantSecretRepository,
        private readonly auditLog: AuditLogService,
        @Inject(SECRET_REFERENCES)
        private readonly references: SecretReferences,
        @Inject(SECRET_USAGE)
        private readonly usage: SecretUsage,
    ) {}

    getAll(tenantId: string): Promise<TenantSecret[]> {
        return this.repo.listForTenant(tenantId);
    }

    /** The secret, or null when the tenant has none with this ID. */
    find(tenantId: string, id: string): Promise<TenantSecret | null> {
        return this.repo.findForTenant(tenantId, id);
    }

    async getById(tenantId: string, id: string): Promise<TenantSecret> {
        const secret = await this.repo.findForTenant(tenantId, id);
        if (!secret) throw new NotFoundException(`Secret '${id}' not found`);
        return secret;
    }

    /** The resources of the tenant that name the secret. */
    usedBy(tenantId: string, id: string): Promise<SecretUser[]> {
        return this.usage.usedBy(tenantId, id);
    }

    /**
     * Refuses a caller who may not change the secret: one that may not
     * grant the roles of a client whose secret it is, who could otherwise
     * set its value and sign in as that client.
     */
    assertMayChange(
        tenantId: string,
        id: string,
        callerRoles: readonly string[],
    ): Promise<void> {
        return this.usage.assertMayChange(tenantId, id, callerRoles);
    }

    async create(
        tenantId: string,
        input: CreateSecret,
        actorToken?: TokenPayload,
        requestMeta?: AuditLogRequestMeta,
        options: SecretWriteOptions = {},
    ): Promise<TenantSecret> {
        const { spec, value } = await this.readSpec(tenantId, input);
        if (spec.source.type === "stored" && value === undefined)
            throw new BadRequestException(NEW_VALUE_REQUIRED);
        await this.assertSourceNotNamed(
            tenantId,
            input.id,
            spec.source,
            undefined,
            options,
        );
        const now = new Date();
        const saved = await this.repo.create(
            {
                ...spec,
                id: input.id,
                tenantId,
                valueUpdatedAt: value === undefined ? null : now,
                revision: 0,
                createdAt: now,
                updatedAt: now,
            },
            value,
        );
        if (actorToken) {
            const after = describeForLog(saved);
            await this.auditLog.record({
                tenantId,
                actionType: "secret_created",
                actor: resolveAuditActor(actorToken),
                changedFields: getChangedFields(undefined, after),
                after,
                requestMeta,
            });
        }
        return saved;
    }

    /**
     * Replaces the secret. A stored value is kept when the request sends
     * none, but only while the request does not let it go anywhere new:
     * whoever adds a field or an origin must know the value.
     */
    async replace(
        tenantId: string,
        id: string,
        input: UpdateSecret,
        actorToken?: TokenPayload,
        requestMeta?: AuditLogRequestMeta,
        options: SecretWriteOptions = {},
    ): Promise<TenantSecret> {
        const existing = await this.getById(tenantId, id);
        if (actorToken)
            await this.assertMayChange(tenantId, id, actorToken.roles ?? []);
        const { spec, value } = await this.readSpec(tenantId, input);
        await this.assertSourceNotNamed(
            tenantId,
            id,
            spec.source,
            existing,
            options,
        );
        const now = new Date();
        let nextValue: string | null | undefined;
        let valueUpdatedAt: Date | null;
        if (spec.source.type !== "stored") {
            nextValue = null;
            valueUpdatedAt = null;
        } else if (value !== undefined) {
            nextValue = value;
            valueUpdatedAt = now;
        } else {
            const refusal = keptValueRefusal(existing, spec);
            if (refusal) throw new BadRequestException(refusal);
            nextValue = undefined;
            valueUpdatedAt = existing.valueUpdatedAt ?? null;
        }
        const saved = await this.repo.replace(
            {
                ...spec,
                id,
                tenantId,
                valueUpdatedAt,
                // The check above holds for the revision that was read:
                // the repository refuses when another request changed it.
                revision: existing.revision + 1,
                createdAt: existing.createdAt,
                updatedAt: now,
            },
            nextValue,
        );
        await this.usage.replaced(tenantId, id);
        if (actorToken) {
            const before = describeForLog(existing);
            const after = describeForLog(saved);
            await this.auditLog.record({
                tenantId,
                actionType: "secret_updated",
                actor: resolveAuditActor(actorToken),
                // The value itself is never logged; that it was replaced is.
                changedFields: [
                    ...getChangedFields(before, after),
                    ...(value === undefined ? [] : ["value"]),
                ],
                before,
                after,
                requestMeta,
            });
        }
        return saved;
    }

    /**
     * Why storing `input` as the secret `id` would be refused, without
     * storing it: `value-required` when a stored secret needs its value
     * (a new one, or one that would go somewhere new), `refused` for
     * anything else a create or replace answers `400` for. For plans.
     */
    async refusal(
        tenantId: string,
        id: string,
        input: UpdateSecret,
    ): Promise<
        { reason: "value-required" | "refused"; message: string } | undefined
    > {
        let read: { spec: TenantSecretSpec; value?: string };
        try {
            read = await this.readSpec(tenantId, input);
        } catch (error) {
            if (error instanceof BadRequestException)
                return { reason: "refused", message: error.message };
            throw error;
        }
        if (read.spec.source.type !== "stored" || read.value !== undefined)
            return undefined;
        const existing = await this.repo.findForTenant(tenantId, id);
        const message = existing
            ? keptValueRefusal(existing, read.spec)
            : NEW_VALUE_REQUIRED;
        return message ? { reason: "value-required", message } : undefined;
    }

    /**
     * Why the secret `id` may not read `source`, or undefined: a stored field
     * of the tenant names that source directly and would stop being read,
     * and the secret does not read it already (`existingSource`). A field
     * the import rewrites (`options.rewrites`) is left to the import's plan.
     * For plans, and for every create and replace.
     */
    async sourceNamedRefusal(
        tenantId: string,
        id: string,
        source: unknown,
        existingSource: unknown,
        options: SecretWriteOptions = {},
    ): Promise<string | undefined> {
        const identity = secretSourceIdentity(source);
        if (
            identity === undefined ||
            secretSourceIdentity(existingSource) === identity
        )
            return undefined;
        const fields = (
            await this.usage.namingSource(tenantId, identity)
        ).filter((field) => !options.rewrites?.(field));
        return fields.length > 0
            ? sourceNamedMessage(
                  id,
                  sourceReference(source as TenantSecretSource) ?? identity,
                  fields.map((field) => field.description),
              )
            : undefined;
    }

    /**
     * Refuses what {@link sourceNamedRefusal} names.
     *
     * @throws BadRequestException naming the fields
     */
    private async assertSourceNotNamed(
        tenantId: string,
        id: string,
        source: TenantSecretSource,
        existing: TenantSecret | undefined,
        options: SecretWriteOptions,
    ): Promise<void> {
        const refusal = await this.sourceNamedRefusal(
            tenantId,
            id,
            source,
            existing?.source,
            options,
        );
        if (refusal) throw new BadRequestException(refusal);
    }

    /**
     * Whether the secret has `value` as its stored value. For comparing a
     * document with what is stored; the stored value is not given out.
     */
    async hasValue(
        tenantId: string,
        id: string,
        value: string,
    ): Promise<boolean> {
        const stored = (await this.repo.readValue(tenantId, id))?.value;
        if (typeof stored !== "string") return false;
        const a = createHash("sha256").update(stored).digest();
        const b = createHash("sha256").update(value).digest();
        return timingSafeEqual(a, b);
    }

    async delete(
        tenantId: string,
        id: string,
        actorToken?: TokenPayload,
        requestMeta?: AuditLogRequestMeta,
    ): Promise<void> {
        const existing = await this.getById(tenantId, id);
        const usedBy = await this.usage.usedBy(tenantId, id);
        if (usedBy.length > 0)
            throw new TenantSecretInUse(
                id,
                usedBy.map((user) => user.description),
            );
        await this.repo.deleteForTenant(tenantId, id);
        if (actorToken) {
            await this.auditLog.record({
                tenantId,
                actionType: "secret_deleted",
                actor: resolveAuditActor(actorToken),
                before: describeForLog(existing),
                requestMeta,
            });
        }
    }

    /**
     * The checked content of a request, and the value it sends apart from
     * it.
     *
     * @throws BadRequestException for a destination that is no origin, or a
     * source that is not one of the tenant's own
     */
    private async readSpec(
        tenantId: string,
        input: UpdateSecret,
    ): Promise<{ spec: TenantSecretSpec; value?: string }> {
        let destinations: string[] | null = null;
        if (input.destinations) {
            const read = readDestinations(input.destinations);
            if ("invalid" in read)
                throw new BadRequestException(
                    `destinations: ${invalidDestinationsMessage(read.invalid)}`,
                );
            destinations = read.origins;
        }
        const allowAnyDestination = input.allowAnyDestination === true;
        if (allowAnyDestination && destinations)
            throw new BadRequestException(
                "allowAnyDestination: cannot be combined with destinations; list the origins, or allow any destination",
            );
        if (!allowAnyDestination && !destinations)
            throw new BadRequestException(
                "destinations: list the origins the value may be sent to, or set allowAnyDestination to let whoever writes a field that names the secret choose the address",
            );
        let source: TenantSecretSource;
        let value: string | undefined;
        if (input.source.type === "stored") {
            source = { type: "stored" };
            value = input.source.value;
        } else {
            source = input.source;
            await this.assertSource(tenantId, source, input.uses);
        }
        return {
            spec: {
                description: input.description ?? null,
                source,
                uses: [...new Set(input.uses)],
                destinations,
                allowAnyDestination,
            },
            value,
        };
    }

    private async assertSource(
        tenantId: string,
        source: TenantSecretSource,
        uses: readonly string[],
    ): Promise<void> {
        const reference = sourceReference(source);
        if (reference === undefined) return;
        try {
            // The source itself counts as a use: a reference a kind keeps to
            // itself, such as a credential of the tenant's kms.json, cannot
            // become a secret, whatever its uses. Every field naming the
            // reference would stop reading it once the secret exists.
            await this.references.assertOwn(reference, tenantId, [
                ...uses,
                SECRET_SOURCE_USE,
            ]);
        } catch (error) {
            if (
                error instanceof SecretReferenceRefusedError ||
                error instanceof SecretReferenceInvalidError
            )
                throw new BadRequestException(`source: ${error.message}`);
            throw error;
        }
    }
}

const NEW_VALUE_REQUIRED = "source.value: a new stored secret needs a value";

/** The use of a reference as a secret's source, for reservations. */
const SECRET_SOURCE_USE = "Secret:source";

/**
 * Why a replace that sends no value cannot keep the stored one, or
 * undefined when it can.
 */
function keptValueRefusal(
    existing: TenantSecret,
    spec: TenantSecretSpec,
): string | undefined {
    if (existing.source.type !== "stored")
        return "source.value: the secret has no stored value yet; send one";
    if (widens(existing, spec))
        return "source.value: send the value again to add a field to uses, add an origin or allow any destination; a stored value is only kept while it goes nowhere new";
    return undefined;
}

/** A secret as the audit log records it. It holds no value. */
function describeForLog(secret: TenantSecret): Record<string, unknown> {
    return {
        id: secret.id,
        description: secret.description ?? null,
        source: secret.source,
        uses: secret.uses,
        destinations: secret.destinations ?? null,
        allowAnyDestination: secret.allowAnyDestination === true,
        valueUpdatedAt: secret.valueUpdatedAt?.toISOString() ?? null,
    };
}

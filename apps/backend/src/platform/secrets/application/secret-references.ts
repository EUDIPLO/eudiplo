import { parseSecretReference } from "@eudiplo/config-format/config-values.js";
import { SecretReferenceRefusedError } from "../domain/secret-errors.js";
import type { SecretUse } from "../domain/secret-use.js";
import { SecretValue } from "../domain/secret-value.js";
import type { SecretReservations } from "../ports/secret-reservations.js";
import type { SecretResolver } from "./secret-resolver.js";

export const SECRET_REFERENCES = Symbol("SECRET_REFERENCES");

/**
 * The values of secret fields, which may be secret references such as
 * `${vault:kv/eudiplo/acme/shop#token}`.
 *
 * The backend always reads them under a policy (SecretsModule): the
 * operator's `secret-policy.json` in `CONFIG_FOLDER`, or without one the
 * policy that lets each tenant name its own variables, `EUDIPLO_<TENANT>__…`.
 * Constructed without a resolver, as in tests, every value is a literal,
 * also text that looks like a reference.
 */
export class SecretReferences {
    constructor(private readonly resolver?: SecretResolver) {}

    /** Whether references are read, which is the case with a resolver. */
    get enabled(): boolean {
        return this.resolver !== undefined;
    }

    /**
     * Has every later check and read also ask `reservations` which kind keeps a
     * reference of a tenant's own namespace to itself. Without a policy no
     * reference is read, so there is nothing to reserve.
     */
    reserve(reservations: SecretReservations): void {
        this.resolver?.reserve(reservations);
    }

    /**
     * Whether `value` is read as a reference: while a policy is set, every
     * value of the form `${<source>:…}`, also a malformed one, which
     * {@link assertAllowed} then refuses instead of storing it as a literal.
     */
    isReference(value: string): boolean {
        return this.enabled && parseSecretReference(value) !== undefined;
    }

    /**
     * Whether `value` may be shown in a response or audit entry: only a
     * well-formed reference while a policy is set. Anything else, also text
     * that only looks like a reference, may be a literal secret.
     */
    isShown(value: string): boolean {
        return this.enabled && parseSecretReference(value)?.ok === true;
    }

    /**
     * Checks a value before it is stored, without reading it. A literal
     * passes.
     *
     * @throws SecretReferenceInvalidError when it is a malformed reference
     * @throws SecretReferenceRefusedError when the policy refuses it for `use`
     */
    assertAllowed(value: string, use: SecretUse): void {
        if (this.resolver && this.isReference(value))
            this.resolver.check(value, use);
    }

    /**
     * Checks, without reading it, that the tenant may define a secret of its
     * own that reads the reference `text` and may be used in `fields`.
     *
     * @throws SecretReferenceInvalidError when `text` is no valid reference
     * @throws SecretReferenceRefusedError when the reference is not one of
     * the tenant's own, or a kind keeps it from one of the fields
     */
    assertOwn(text: string, tenantId: string, fields: readonly string[]): void {
        this.ownResolver(text).checkOwn(text, tenantId, fields);
    }

    /** The resolver; without one no source is read. */
    private ownResolver(text: string): SecretResolver {
        if (!this.resolver)
            throw new SecretReferenceRefusedError(
                text,
                "secret sources are not read here",
            );
        return this.resolver;
    }

    /**
     * The value of the reference `text` for a secret the tenant of
     * `use.scope` defined itself: checked as {@link assertOwn} for the field
     * of `use`, then read.
     *
     * @throws what {@link assertOwn} and {@link SecretResolver.resolve} throw
     */
    async valueOfOwn(text: string, use: SecretUse): Promise<SecretValue> {
        const resolver = this.ownResolver(text);
        if (use.scope.type !== "tenant")
            throw new SecretReferenceRefusedError(
                text,
                "only a tenant defines secrets of its own",
            );
        resolver.checkOwn(text, use.scope.tenantId, [use.field]);
        return resolver.resolve(text, use);
    }

    /**
     * The value to use: a reference resolved under the policy, a literal as
     * it is.
     *
     * @throws what {@link SecretResolver.resolve} throws, for a reference
     */
    valueOf(value: string, use: SecretUse): Promise<SecretValue> {
        return this.resolver && this.isReference(value)
            ? this.resolver.resolve(value, use)
            : Promise.resolve(new SecretValue(value));
    }
}

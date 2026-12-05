import { parseSecretReference } from "@eudiplo/config-format/config-values.js";
import { SecretReferenceRefusedError } from "../domain/secret-errors.js";
import type { SecretScope, SecretUse } from "../domain/secret-use.js";
import { SecretValue } from "../domain/secret-value.js";
import type { SecretReservations } from "../ports/secret-reservations.js";
import type { SecretResolver } from "./secret-resolver.js";

export const SECRET_REFERENCES = Symbol("SECRET_REFERENCES");

/**
 * The values of secret fields, which may be secret references such as
 * `${vault:kv/eudiplo/acme/shop#token}`.
 *
 * References are only read while the operator sets a secret policy
 * (`secret-policy.json` in `CONFIG_FOLDER`). Without one, every value is a literal, as before,
 * also text that looks like a reference.
 */
export class SecretReferences {
    constructor(private readonly resolver?: SecretResolver) {}

    /** Whether a secret policy is set. */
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
     * Checks, without reading it, that `scope` may define a secret of its
     * own that reads the reference `text` and may be used in `fields`.
     *
     * @throws SecretReferenceInvalidError when `text` is no valid reference
     * @throws SecretReferenceRefusedError when no policy is set, the
     * reference lies outside the scope's own namespaces, or a kind keeps it
     * from one of the fields
     */
    assertOwn(
        text: string,
        scope: SecretScope,
        fields: readonly string[],
    ): void {
        this.ownResolver(text).checkOwn(text, scope, fields);
    }

    /** The resolver, which only a secret policy gives. */
    private ownResolver(text: string): SecretResolver {
        if (!this.resolver)
            throw new SecretReferenceRefusedError(
                text,
                "this instance has no secret policy, so no secret can be read from a source",
            );
        return this.resolver;
    }

    /**
     * The value of the reference `text` for a secret `use.scope` defined
     * itself: checked as {@link assertOwn} for the field of `use`, then read.
     *
     * @throws what {@link assertOwn} and {@link SecretResolver.resolve} throw
     */
    async valueOfOwn(text: string, use: SecretUse): Promise<SecretValue> {
        const resolver = this.ownResolver(text);
        resolver.checkOwn(text, use.scope, [use.field]);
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

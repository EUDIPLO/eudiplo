import { createHash } from "node:crypto";
import { Logger } from "@nestjs/common";
import type { JWK } from "jose";
import {
    SecretMissingError,
    SecretReferenceInvalidError,
    SecretReferenceRefusedError,
    SecretUnavailableError,
} from "../../../../platform/secrets/domain/secret-errors.js";
import type { SecretFieldValue } from "../../../../platform/secrets/domain/secret-field-value.js";
import type { SecretUse } from "../../../../platform/secrets/domain/secret-use.js";
import type { SecretValue } from "../../../../platform/secrets/domain/secret-value.js";
import {
    TenantSecretRefused,
    TenantSecretUnknown,
} from "../../../../platform/secrets/tenant-secrets/domain/tenant-secret.js";
import type { KmsProviderConfig } from "../../schemas/kms-config.schema.js";
import type {
    KmsAdapter,
    KmsAdapterCapabilities,
    KmsHealthResult,
    KmsKeyMaterial,
    KmsKeyRef,
    KmsSigningAlg,
} from "../kms-adapter.js";
import { KmsCredentialError } from "../kms-credential-error.js";
import { withCredential } from "../kms-credential-references.js";

/**
 * A credential of a provider that is read when the provider is used: a
 * secret reference (`${env:…}`, `${vault:…}`), or a secret of the tenant
 * that it names (`{ "secretRef": "<id>" }`).
 */
export interface KmsReadCredential {
    /** Its path below the provider. */
    path: (string | number)[];
    value: SecretFieldValue;
}

/** Reads a credential, checked for its use each time (SecretFieldValues). */
export interface KmsCredentialReader {
    valueOf(value: SecretFieldValue, use: SecretUse): Promise<SecretValue>;
}

/**
 * What the health tells about a provider of the global file whose
 * credentials cannot be read; the log names the reason.
 */
export const OPERATOR_CREDENTIALS_UNREADABLE =
    "the credentials of this provider cannot be read";

/** Which kind of credential error a resolver error is, or undefined. */
function credentialErrorKind(
    error: unknown,
): KmsCredentialError["kind"] | undefined {
    if (error instanceof SecretUnavailableError) return "unavailable";
    if (
        error instanceof SecretReferenceRefusedError ||
        error instanceof SecretReferenceInvalidError ||
        error instanceof SecretMissingError ||
        error instanceof TenantSecretUnknown ||
        error instanceof TenantSecretRefused
    )
        return "refused";
    return undefined;
}

/**
 * A KMS provider whose credentials include secret references or name
 * secrets of the tenant. They are read when the provider is used, under the
 * operator's secret policy and, for a named secret, its `uses` and
 * `destinations`, and an adapter is built from the values. While the values
 * stay the same, that adapter is reused; when one changes (a rotated
 * secret after the resolver's cache time, or a secret of the tenant whose
 * value was replaced), a new adapter is built and the old one retired, so
 * its connections or HSM session close once running operations had time to
 * finish.
 */
export class ReferencedKmsAdapter implements KmsAdapter {
    readonly providerId: string;
    readonly type: KmsAdapter["type"];
    readonly capabilities: KmsAdapterCapabilities;
    private current?: { fingerprint: string; adapter: KmsAdapter };
    private readonly logger = new Logger(ReferencedKmsAdapter.name);

    /**
     * @param references the credentials of `provider` that are references
     * or name a secret of the tenant
     * @param useOf how the credential at a path is used, for the policy
     * @param build builds an adapter; it must do no I/O, as the adapters'
     * constructors do not
     * @param retire disposes an adapter that is no longer handed out
     * @param hideReasons for a provider of the global file: its errors and
     * health tell tenants only that the credentials cannot be read. For a
     * tenant's own provider they also tell whether the configuration has to
     * change. The log names the reference and why in both cases
     */
    constructor(
        private readonly provider: KmsProviderConfig,
        private readonly references: readonly KmsReadCredential[],
        private readonly useOf: (path: KmsReadCredential["path"]) => SecretUse,
        private readonly secrets: KmsCredentialReader,
        private readonly build: (provider: KmsProviderConfig) => KmsAdapter,
        private readonly retire: (adapter: KmsAdapter) => void,
        private readonly hideReasons = false,
    ) {
        // Only for what is known without the credentials; never used. A
        // credential that names a secret is no string, so it gets a text.
        const probe = build(
            references.reduce(
                (probed, credential) =>
                    typeof credential.value === "string"
                        ? probed
                        : withCredential(
                              probed,
                              credential.path,
                              `secret '${credential.value.secretRef}'`,
                          ),
                provider,
            ),
        );
        this.providerId = probe.providerId;
        this.type = probe.type;
        this.capabilities = probe.capabilities;
    }

    /**
     * The credentials' current values.
     *
     * @throws KmsCredentialError, whose message names no reference; the log
     * (which names the reference or the secret's ID, never a value) and the
     * error's cause have the reason
     */
    private async values(): Promise<string[]> {
        try {
            return (
                await Promise.all(
                    this.references.map((credential) =>
                        this.secrets.valueOf(
                            credential.value,
                            this.useOf(credential.path),
                        ),
                    ),
                )
            ).map((value) => value.reveal());
        } catch (error) {
            const kind = credentialErrorKind(error);
            if (!kind) throw error;
            this.warn(error);
            throw new KmsCredentialError(this.providerId, kind, {
                cause: error,
                operatorsProvider: this.hideReasons,
            });
        }
    }

    /** The adapter for the credentials' current values. */
    private async adapter(): Promise<KmsAdapter> {
        const values = await this.values();
        const fingerprint = createHash("sha256")
            .update(JSON.stringify(values))
            .digest("hex");
        // No await from here on, so concurrent calls cannot both build.
        if (this.current?.fingerprint === fingerprint)
            return this.current.adapter;
        const resolved = this.references.reduce(
            (provider, credential, index) =>
                withCredential(provider, credential.path, values[index]),
            this.provider,
        );
        const previous = this.current;
        this.current = { fingerprint, adapter: this.build(resolved) };
        if (previous) this.retire(previous.adapter);
        return this.current.adapter;
    }

    async generateKey(opts: {
        kid: string;
        alg?: KmsSigningAlg;
    }): Promise<KmsKeyMaterial> {
        return (await this.adapter()).generateKey(opts);
    }

    async importKey(opts: {
        kid: string;
        privateJwk: JWK;
        alg?: KmsSigningAlg;
    }): Promise<KmsKeyMaterial> {
        return (await this.adapter()).importKey(opts);
    }

    async sign(
        ref: KmsKeyRef,
        data: Uint8Array,
        alg?: KmsSigningAlg,
    ): Promise<Uint8Array> {
        return (await this.adapter()).sign(ref, data, alg);
    }

    async deleteKey(ref: KmsKeyRef): Promise<void> {
        return (await this.adapter()).deleteKey(ref);
    }

    async health(): Promise<KmsHealthResult> {
        let adapter: KmsAdapter;
        try {
            adapter = await this.adapter();
        } catch (error) {
            // Read-only roles see the health, so it names neither the
            // reference nor the policy's reason; the log has both.
            // values() logs the credential errors; log the others here.
            if (!(error instanceof KmsCredentialError)) this.warn(error);
            return { ok: false, error: this.shownInHealth(error) };
        }
        return adapter.health();
    }

    /** What the health tells about `error`: never its reason. */
    private shownInHealth(error: unknown): string {
        if (this.hideReasons) return OPERATOR_CREDENTIALS_UNREADABLE;
        if (error instanceof KmsCredentialError) return error.message;
        return "this provider cannot be used; the backend's log names the reason";
    }

    /** Logs why the provider cannot be used. */
    private warn(error: unknown): void {
        this.logger.warn(
            `KMS provider '${this.providerId}': ${error instanceof Error ? error.message : String(error)}`,
        );
    }

    async dispose(): Promise<void> {
        const current = this.current;
        this.current = undefined;
        await current?.adapter.dispose?.();
    }
}

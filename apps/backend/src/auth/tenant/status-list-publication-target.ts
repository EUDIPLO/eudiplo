import { createHash } from "node:crypto";
import { STATUS_LIST_PUBLICATION_SECRET_FIELD } from "@eudiplo/config-format/secret-fields.js";
import { BadRequestException } from "@nestjs/common";
import { isSecretRef } from "../../platform/secrets/domain/secret-field-value.js";
import type { SecretUse } from "../../platform/secrets/domain/secret-use.js";
import type { SecretFieldValues } from "../../platform/secrets/tenant-secrets/application/secret-field-values.js";
import { assertSecretFieldValueAllowed } from "../../platform/secrets/tenant-secrets/secret-field-request.js";
import {
    REDACTED_SECRET,
    SecretNotStoredError,
    SecretTargetChangedError,
} from "../../shared/utils/write-only-secrets.util.js";
import type { OutboundUrlPolicyService } from "../../webhook/outbound-url-policy.service.js";
import {
    DEFAULT_STATUS_LIST_KEY_PREFIX,
    STATUS_LIST_PUBLICATION_SECRET_PATH,
    type StatusListPublication,
} from "./schemas/status-list-publication.schema.js";

/** The field of the secret, as secret policies name it in `bound` grants. */
export { STATUS_LIST_PUBLICATION_SECRET_FIELD };

/** Where the secret of a tenant's publication target is used. */
export function statusListPublicationSecretUse(
    tenantId: string,
    target: Pick<StatusListPublication, "endpoint">,
): SecretUse {
    return {
        scope: { type: "tenant", tenantId },
        field: STATUS_LIST_PUBLICATION_SECRET_FIELD,
        destination: target.endpoint,
    };
}

/**
 * Checks a publication target before it is stored: the endpoint against the
 * outbound URL policy (without resolving its host; every connection checks
 * the address again), a secret reference against the secret policy, and a
 * secret of the tenant it names against the secret's `uses` and
 * `destinations`.
 *
 * @param options.later Secrets that are stored after the target, as those of
 * a configuration folder or bundle that also brings the `info.json`: a
 * target that names one passes while the tenant does not have it yet. Every
 * push checks it again.
 * @throws BadRequestException naming the field and the reason
 */
export async function assertStatusListPublicationTarget(
    secrets: SecretFieldValues,
    outbound: Pick<OutboundUrlPolicyService, "refusedUrl">,
    tenantId: string,
    target: StatusListPublication,
    path = "statusListPublication",
    options: { later?: (secretId: string) => boolean } = {},
): Promise<void> {
    const refused = outbound.refusedUrl(target.endpoint);
    if (refused) throw new BadRequestException(`${path}.endpoint: ${refused}`);
    if (target.secretAccessKey === REDACTED_SECRET)
        throw new SecretNotStoredError(`${path}.secretAccessKey`);
    await assertSecretFieldValueAllowed(
        secrets,
        target.secretAccessKey,
        statusListPublicationSecretUse(tenantId, target),
        `${path}.secretAccessKey`,
        options,
    );
}

/**
 * The target of an update in which a `<redacted>` secret is replaced by the
 * stored one. The stored secret is only kept while the endpoint and bucket
 * stay the same: whoever may edit the target could otherwise have it sign
 * requests to a server of their choice.
 *
 * @throws SecretNotStoredError when nothing is stored
 * @throws SecretTargetChangedError when the endpoint or bucket changes
 */
export function restoreStatusListPublicationSecret(
    update: StatusListPublication,
    stored: StatusListPublication | null | undefined,
): StatusListPublication {
    if (update.secretAccessKey !== REDACTED_SECRET) return update;
    if (!stored?.secretAccessKey)
        throw new SecretNotStoredError(STATUS_LIST_PUBLICATION_SECRET_PATH);
    if (update.endpoint !== stored.endpoint)
        throw new SecretTargetChangedError(
            STATUS_LIST_PUBLICATION_SECRET_PATH,
            "endpoint",
        );
    if (update.bucket !== stored.bucket)
        throw new SecretTargetChangedError(
            STATUS_LIST_PUBLICATION_SECRET_PATH,
            "bucket",
        );
    return { ...update, secretAccessKey: stored.secretAccessKey };
}

/**
 * The target for a response or audit entry: a literal secret redacted, a
 * secret reference and the ID of a secret of the tenant (no secret) shown.
 */
export function redactStatusListPublication(
    target: StatusListPublication,
    shown: (value: string) => boolean,
): StatusListPublication {
    return isSecretRef(target.secretAccessKey) ||
        shown(target.secretAccessKey)
        ? target
        : { ...target, secretAccessKey: REDACTED_SECRET };
}

/** The ID of the secret of the tenant that the target names, if any. */
export function statusListPublicationSecretRef(
    target: Pick<StatusListPublication, "secretAccessKey"> | null | undefined,
): string | undefined {
    const value = target?.secretAccessKey;
    return isSecretRef(value) ? value.secretRef : undefined;
}

/** The key prefix of a target, with the default applied. */
export function statusListKeyPrefix(
    target: Pick<StatusListPublication, "prefix">,
): string {
    return target.prefix ?? DEFAULT_STATUS_LIST_KEY_PREFIX;
}

/**
 * Identifies where a target writes: tokens pushed to another place count as
 * not pushed. Credentials are left out, so a rotated key does not push
 * every list again.
 */
export function statusListPublicationFingerprint(
    target: StatusListPublication,
): string {
    return createHash("sha256")
        .update(
            JSON.stringify([
                target.type,
                target.endpoint,
                target.bucket,
                statusListKeyPrefix(target),
            ]),
        )
        .digest("hex")
        .slice(0, 32);
}

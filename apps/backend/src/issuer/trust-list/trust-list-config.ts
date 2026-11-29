import type { TrustListCreateDto } from "./dto/trust-list-create.dto.js";
import type { TrustListScheme } from "./dto/trust-list-scheme.dto.js";
import type { TrustList } from "./entities/trust-list.entity.js";

/**
 * The trust list in the format that creates it. `scheme` is missing on a
 * list stored by an earlier release that has not been updated yet (see
 * `upgradeIssues`), and a list that mixed wallet and attestation providers
 * keeps the `providerType` of its entities: such an export does not import
 * until it is fixed.
 */
export type TrustListConfig = Omit<TrustListCreateDto, "scheme"> & {
    scheme?: TrustListScheme;
};

/**
 * The trust list in the format that creates it: the response of its export
 * endpoint and the `spec` of its configuration document. A nullable column
 * comes back as null; the create schema only accepts an absent field, so it
 * is left out to keep the result importable.
 */
export function trustListConfig(
    trustList: Pick<
        TrustList,
        | "id"
        | "description"
        | "keyChainId"
        | "entityConfig"
        | "data"
        | "profile"
        | "scheme"
        | "identifiers"
    >,
): TrustListConfig {
    return {
        id: trustList.id,
        description: trustList.description ?? undefined,
        keyChainId: trustList.keyChainId,
        profile: trustList.profile ?? undefined,
        scheme: trustList.scheme ?? undefined,
        identifiers: trustList.identifiers ?? undefined,
        entities: trustList.entityConfig ?? [],
        data: trustList.data,
    };
}

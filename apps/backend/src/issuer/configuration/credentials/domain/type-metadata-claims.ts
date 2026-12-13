import { flattenFields } from "../utils/derive.js";
import type { ClaimFieldDefinition } from "../utils/types.js";

type Problem = { path: (string | number)[]; message: string };

/** A claim metadata entry of hosted type metadata (SD-JWT VC "Claim Metadata"). */
interface TypeMetadataClaim {
    path: (string | number | null)[];
    mandatory?: boolean;
    sd?: "always" | "allowed" | "never";
}

/**
 * Whether the field path covers the claim path: the same segments, where a
 * `null` (every element) of the field also covers an array index of the claim.
 */
const covers = (field: readonly unknown[], claim: readonly unknown[]) =>
    field.length === claim.length &&
    field.every(
        (segment, index) =>
            segment === claim[index] ||
            (segment === null && typeof claim[index] === "number"),
    );

/**
 * Claim metadata of hosted type metadata that contradicts what the
 * configuration issues. Holders and verifiers validate the credential against
 * it and reject it on a mismatch (SD-JWT VC "Claim Metadata"): `sd: always`
 * needs a field with `disclosable`, `sd: never` one without, and `mandatory`
 * a field with `mandatory`. The disclosure frame comes only from the fields,
 * so a claim without a field is never disclosable, and only a mandatory field
 * makes sure the claim is issued.
 * @returns one problem per contradiction, with its path below the claims array
 */
export function typeMetadataClaimProblems(
    fields: readonly ClaimFieldDefinition[] | undefined,
    claims: readonly TypeMetadataClaim[] | undefined,
): Problem[] {
    if (!claims?.length) return [];
    const flat = flattenFields([...(fields ?? [])]);
    const problems: Problem[] = [];
    claims.forEach((claim, index) => {
        const field = flat.find((candidate) =>
            covers(candidate.path, claim.path),
        );
        const disclosable = field?.disclosable === true;
        if (claim.sd === "always" && !disclosable)
            problems.push({
                path: [index, "sd"],
                message: field
                    ? "sd is always, but the field with this path is not disclosable."
                    : "sd is always, but no field has this path, so the claim is not disclosable.",
            });
        if (claim.sd === "never" && disclosable)
            problems.push({
                path: [index, "sd"],
                message:
                    "sd is never, but the field with this path is disclosable.",
            });
        if (claim.mandatory === true && field?.mandatory !== true)
            problems.push({
                path: [index, "mandatory"],
                message: field
                    ? "mandatory is true, but the field with this path is not mandatory, so the claim can be missing."
                    : "mandatory is true, but no field has this path, so the claim can be missing.",
            });
    });
    return problems;
}

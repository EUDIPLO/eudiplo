import {
    isMdocImageElement,
    MDOC_IMAGE_FIELD_MESSAGE,
} from "@eudiplo/config-format/mdoc-image-elements.js";
import {
    mdocDataElementFields,
    mdocDefaultNamespace,
} from "../utils/derive.js";
import type { ClaimFieldDefinition } from "../utils/types.js";

/**
 * The fields of an mDOC configuration that would issue an image element
 * (`portrait` and the others in `MDOC_IMAGE_ELEMENTS`) as anything
 * other than a byte string: every one needs type `string` and format `byte`.
 * @returns one problem per such field, with the path of its top-level field
 */
export function mdocImageFieldProblems(
    fields: readonly ClaimFieldDefinition[] | undefined,
    docType: string | undefined,
): { path: (string | number)[]; message: string }[] {
    if (!fields?.length) return [];
    const defaultNamespace = mdocDefaultNamespace(
        docType || "org.iso.18013.5.1.mDL",
    );
    return mdocDataElementFields([...fields], defaultNamespace)
        .filter(
            (field) =>
                isMdocImageElement(field.namespace, field.element) &&
                (field.type !== "string" || field.format !== "byte"),
        )
        .map((field) => ({
            path: ["fields", field.index],
            message: `${field.namespace}/${field.element} ${MDOC_IMAGE_FIELD_MESSAGE}`,
        }));
}

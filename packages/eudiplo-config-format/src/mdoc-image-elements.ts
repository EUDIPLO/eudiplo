// mDOC data elements that carry an image. ISO/IEC 18013-5 (mDL), ISO/IEC
// 23220-2 and the PID Rulebook encode them as a byte string (bstr); a claim
// field for one needs type "string" and format "byte" (CredentialConfig v9),
// so mDOC issuance decodes the base64 value instead of issuing it as text.

/**
 * Image data elements per mDOC namespace. The CredentialConfig v8 to v9 step
 * and the database migration MdocImageFieldsByteFormat1788210000000 apply
 * this list: once released, add an element only with a new format version
 * step and a new database migration, so their results do not change.
 */
export const MDOC_IMAGE_ELEMENTS: Readonly<Record<string, readonly string[]>> =
    {
        "org.iso.18013.5.1": ["portrait", "signature_usual_mark"],
        "org.iso.23220.1": ["portrait"],
        "eu.europa.ec.eudi.pid.1": ["portrait"],
    };

/** Whether `element` of `namespace` carries an image (see {@link MDOC_IMAGE_ELEMENTS}). */
export function isMdocImageElement(
    namespace: string,
    element: string,
): boolean {
    // An own property only: a namespace such as `constructor` must not
    // read Object.prototype.
    return (
        Object.hasOwn(MDOC_IMAGE_ELEMENTS, namespace) &&
        MDOC_IMAGE_ELEMENTS[namespace].includes(element)
    );
}

/** Why an image element's field or claim is refused. */
export const MDOC_IMAGE_FIELD_MESSAGE =
    'carries an image, which mDOC encodes as a byte string: declare it with type "string" and format "byte" (a base64 or base64url value)';

/**
 * The namespace of fields that name none: the mDL's for the mDL document
 * type, else the document type. The backend (`utils/derive.ts`) and the SDK
 * use the same rule.
 */
export function mdocDefaultNamespace(docType: string): string {
    return docType === "org.iso.18013.5.1.mDL" ? "org.iso.18013.5.1" : docType;
}

/** An image element field `byteFormatForMdocImageFields` found. */
export interface MdocImageField {
    /** JSON pointer below the fields, such as `/1` or `/0/children/2`. */
    pointer: string;
    namespace: string;
    element: string;
}

type Segment = string | number | null;

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Gives the image element fields of an mDOC configuration (`config.format`
 * `mso_mdoc`) the format `byte`, nested fields of objects included: a
 * `string` field without a format gets it (`changed`), a field of another
 * type or format is left as it is (`refused`). Namespaces resolve as the
 * backend resolves them: the field's `namespace`, else the first segment of
 * a path of two or more, else the parent's, else the document type's.
 * Pure: the input is not changed.
 */
export function byteFormatForMdocImageFields(
    config: unknown,
    fields: unknown,
): { fields: unknown; changed: MdocImageField[]; refused: MdocImageField[] } {
    const changed: MdocImageField[] = [];
    const refused: MdocImageField[] = [];
    if (
        !isRecord(config) ||
        config.format !== "mso_mdoc" ||
        !Array.isArray(fields)
    )
        return { fields, changed, refused };
    const defaultNamespace = mdocDefaultNamespace(
        typeof config.docType === "string" && config.docType
            ? config.docType
            : "org.iso.18013.5.1.mDL",
    );
    const visit = (
        list: unknown[],
        pointer: string,
        parent?: { path: Segment[]; namespace?: string },
    ): unknown[] =>
        list.map((field, index) => {
            if (!isRecord(field) || !Array.isArray(field.path)) return field;
            const own = field.path as Segment[];
            const path =
                parent &&
                !(
                    own.length >= parent.path.length &&
                    parent.path.every((segment, i) => segment === own[i])
                )
                    ? [...parent.path, ...own]
                    : own;
            const namespace =
                typeof field.namespace === "string"
                    ? field.namespace
                    : !parent && path.length > 1 && typeof path[0] === "string"
                      ? path[0]
                      : (parent?.namespace ?? defaultNamespace);
            const relative = path[0] === namespace ? path.slice(1) : path;
            const here = `${pointer}/${index}`;
            let next: Record<string, unknown> = field;
            const element = relative.length === 1 ? relative[0] : undefined;
            if (
                typeof element === "string" &&
                isMdocImageElement(namespace, element) &&
                field.format !== "byte"
            ) {
                if (field.type === "string" && field.format === undefined) {
                    changed.push({ pointer: here, namespace, element });
                    next = { ...field, format: "byte" };
                } else {
                    refused.push({ pointer: here, namespace, element });
                }
            }
            const original = field.children;
            if (field.type === "object" && Array.isArray(original)) {
                const children = visit(original, `${here}/children`, {
                    path,
                    namespace,
                });
                if (children.some((child, i) => child !== original[i]))
                    next = { ...next, children };
            }
            return next;
        });
    const result = visit(fields, "");
    return {
        fields: changed.length > 0 ? result : fields,
        changed,
        refused,
    };
}

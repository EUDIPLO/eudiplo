import { sanitizeConstraints } from "./constraints";
import type {
  ClaimFieldDefinition,
  ClaimMetadata,
  JsonSchema,
} from "./types";

const JSON_SCHEMA_DRAFT_2020_12 = "https://json-schema.org/draft/2020-12/schema";

type Segment = string | number | null;

function resolveChildPath(
  parentPath: Segment[],
  parentType: ClaimFieldDefinition["type"],
  childPath: Segment[],
): Segment[] {
  if (childPath.length >= parentPath.length) {
    const startsWithParent = parentPath.every((seg, i) => seg === childPath[i]);
    if (startsWithParent) {
      return childPath;
    }
  }

  // For array parents, support relative child paths without an explicit
  // array marker (null/number) by inserting the item step automatically.
  // Breaking change: relative child paths using a leading null marker are rejected.
  // A child path of just [null] describes the items themselves.
  if (
    parentType === "array" &&
    childPath.length > 0
  ) {
    if (childPath[0] === null) {
      if (childPath.length > 1) {
        throw new Error(
          "Relative child paths under array parents must not start with null. " +
            "Use ['field'] instead of [null, 'field']."
        );
      }
      return [...parentPath, null];
    }

    if (typeof childPath[0] !== "number") {
      return [...parentPath, null, ...childPath];
    }
  }

  return [...parentPath, ...childPath];
}

export function flattenFields(fields: ClaimFieldDefinition[]): ClaimFieldDefinition[] {
  const result: ClaimFieldDefinition[] = [];

  for (const field of fields) {
    const { children, ...fieldWithoutChildren } = field;
    result.push(fieldWithoutChildren);

    if (children && children.length > 0) {
      const resolvedChildren: ClaimFieldDefinition[] = children.map((child) => ({
        ...child,
        // An mdoc child lives in the namespace of its parent unless it names its own.
        namespace: child.namespace ?? field.namespace,
        path: resolveChildPath(field.path, field.type, child.path),
      }));
      result.push(...flattenFields(resolvedChildren));
    }
  }

  return result;
}

function segmentToKey(segment: Segment): string {
  if (segment === null) {
    return "*";
  }
  return String(segment);
}

// Keys come from stored path segments and namespaces, so `__proto__`,
// `constructor` or `toString` must neither read inherited members nor write
// to Object.prototype: only own properties are read, and keys are defined as
// own data properties.
function getOwn<T = unknown>(target: object, key: string): T | undefined {
  return Object.hasOwn(target, key)
    ? (target as Record<string, T>)[key]
    : undefined;
}

function setOwn(target: object, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

function getOrCreateChild(
  target: Record<string, unknown>,
  key: string,
  nextIsArray: boolean,
): Record<string, unknown> | unknown[] {
  const current = getOwn(target, key);
  if (current !== undefined) {
    if (Array.isArray(current)) {
      return current;
    }
    if (typeof current === "object" && current !== null) {
      return current as Record<string, unknown>;
    }
  }

  const created: Record<string, unknown> | unknown[] = nextIsArray ? [] : {};
  setOwn(target, key, created);
  return created;
}

function setValueAtPath(
  target: Record<string, unknown>,
  path: Segment[],
  value: unknown,
): void {
  if (path.length === 0) {
    return;
  }

  let cursor: Record<string, unknown> | unknown[] = target;

  for (let index = 0; index < path.length; index += 1) {
    const segment = path[index];
    const isLast = index === path.length - 1;
    const next = path[index + 1];

    if (Array.isArray(cursor)) {
      const arrayIndex =
        typeof segment === "number" ? segment : Number(segmentToKey(segment));
      if (!Number.isFinite(arrayIndex) || arrayIndex < 0) {
        return;
      }

      if (isLast) {
        cursor[arrayIndex] = value;
        return;
      }

      const current = cursor[arrayIndex];
      if (typeof current !== "object" || current === null) {
        cursor[arrayIndex] = typeof next === "number" ? [] : {};
      }

      cursor = cursor[arrayIndex] as Record<string, unknown> | unknown[];
      continue;
    }

    const key = segmentToKey(segment);
    if (isLast) {
      setOwn(cursor, key, value);
      return;
    }

    cursor = getOrCreateChild(cursor, key, typeof next === "number");
  }
}

function getDisplayTitle(display: ClaimFieldDefinition["display"]):
  | string
  | undefined {
  if (!display || display.length === 0) {
    return undefined;
  }

  const en = display.find((entry) => entry.locale.toLowerCase().startsWith("en"));
  return en?.name ?? display[0]?.name;
}

/**
 * Merges a newly-built leaf schema with an existing intermediate node.
 * When child fields have already been registered under a key via ensureSchemaNode,
 * the existing `properties` and `required` arrays must be preserved so that
 * formly can render the nested controls correctly.
 */
function mergeLeafSchema(existing: JsonSchema, next: JsonSchema): JsonSchema {
  const merged: JsonSchema = { ...next };
  if (existing.properties && Object.keys(existing.properties).length > 0) {
    merged.properties = existing.properties;
  }
  if (Array.isArray(existing.required) && existing.required.length > 0) {
    merged.required = existing.required;
  }
  return merged;
}

function isArrayPathSegment(segment: Segment): boolean {
  return typeof segment === "number" || segment === null;
}

function ensureSchemaNode(root: JsonSchema, path: Segment[]): JsonSchema {
  let cursor = root;

  for (const segment of path) {
    if (isArrayPathSegment(segment)) {
      if (cursor.type !== "array") {
        cursor.type = "array";
      }

      if (
        !cursor.items ||
        typeof cursor.items !== "object" ||
        Array.isArray(cursor.items)
      ) {
        cursor.items = {
          type: "object",
          properties: {},
        };
      }

      cursor = cursor.items as JsonSchema;
      continue;
    }

    const key = segmentToKey(segment);
    cursor.properties ??= {};

    let child = getOwn<JsonSchema>(cursor.properties, key);
    if (!child) {
      child = {
        type: "object",
        properties: {},
      };
      setOwn(cursor.properties, key, child);
    }

    cursor = child;
  }

  return cursor;
}

function ensureFrameNode(
  root: Record<string, unknown>,
  path: Segment[],
): Record<string, unknown> {
  let cursor = root;

  for (const segment of path) {
    const key = segmentToKey(segment);
    let current = getOwn(cursor, key);
    if (!current || typeof current !== "object" || Array.isArray(current)) {
      current = {};
      setOwn(cursor, key, current);
    }

    cursor = current as Record<string, unknown>;
  }

  return cursor;
}

export function buildClaims(
  fields: ClaimFieldDefinition[],
): Record<string, unknown> {
  const claims: Record<string, unknown> = {};

  for (const field of flattenFields(fields)) {
    if (!Object.prototype.hasOwnProperty.call(field, "defaultValue")) {
      continue;
    }

    setValueAtPath(claims, field.path, field.defaultValue);
  }

  return claims;
}

export function buildDisclosureFrame(
  fields: ClaimFieldDefinition[],
): Record<string, unknown> | undefined {
  const frame: Record<string, unknown> = {};
  let hasDisclosure = false;

  for (const field of flattenFields(fields)) {
    if (!field.disclosable || field.path.length === 0) {
      continue;
    }

    const parentPath = field.path.slice(0, -1);
    const leaf = segmentToKey(field.path.at(-1) ?? "");

    const node = ensureFrameNode(frame, parentPath);
    const existing = Array.isArray(node._sd) ? node._sd : [];
    if (!existing.includes(leaf)) {
      existing.push(leaf);
      node._sd = existing;
    }

    hasDisclosure = true;
  }

  return hasDisclosure ? frame : undefined;
}

/**
 * The namespace an mdoc issuer puts claims in that name none of their own:
 * `org.iso.18013.5.1` for the mDL, the docType itself for any other.
 */
export function mdocDefaultNamespace(docType: string): string {
  return docType === "org.iso.18013.5.1.mDL" ? "org.iso.18013.5.1" : docType;
}

/**
 * The fields with `defaultNamespace` given to each top-level field that names
 * no namespace and whose path does not start with one,
 * so its claims path pointers, and those of its children, have the two
 * components OID4VCI 1.0 Appendix C.2 requires. Metadata and default values
 * resolve namespaces this way, as in the backend.
 */
function withDefaultNamespace(
  fields: ClaimFieldDefinition[],
  defaultNamespace: string | undefined,
): ClaimFieldDefinition[] {
  if (!defaultNamespace) {
    return fields;
  }
  // `["address", "street"]` names the namespace `address`, unless `address`
  // is a data element itself: described by a field, or an array the path
  // goes into (`["nationalities", 0]`).
  const elements = new Set(
    fields
      .filter((field) => getFieldNamespace(field) === undefined)
      .map((field) => field.path[0]),
  );
  return fields.map((field) =>
    !field.namespace &&
    (elements.has(field.path[0]) || typeof field.path[1] !== "string")
      ? { ...field, namespace: defaultNamespace }
      : field,
  );
}

/**
 * The path a field's claims metadata names, before the namespace is put in
 * front: a path that already starts with the field's namespace loses that
 * segment, so the namespace is not named twice. Empty when there is no
 * claim to describe.
 */
function claimMetadataPath(field: ClaimFieldDefinition): Segment[] {
  return field.namespace
    ? namespaceRelativePath(field, field.namespace)
    : field.path;
}

function isElementIndex(segment: Segment): segment is number {
  return (
    typeof segment === "number" &&
    Number.isSafeInteger(segment) &&
    segment >= 0
  );
}

/**
 * The `claims` entries of a credential configuration's metadata.
 * @param defaultNamespace for `mso_mdoc`, the namespace of the docType
 *   ({@link mdocDefaultNamespace}): put in front of fields that name no
 *   namespace, where the issuer puts their values.
 */
export function buildClaimsMetadata(
  fields: ClaimFieldDefinition[],
  defaultNamespace?: string,
): ClaimMetadata[] {
  return flattenFields(withDefaultNamespace(fields, defaultNamespace))
    .map((field) => ({ field, path: claimMetadataPath(field) }))
    .filter(({ path }) => path.length > 0)
    .map(({ field, path }) => {
      // A claims path pointer (OID4VCI 1.0 Appendix C): `null` selects every
      // array element and a non-negative integer one element. Other numbers
      // are no valid index and become strings, as in the backend.
      const metadata: ClaimMetadata = {
        path: path.map((segment) =>
          segment === null || isElementIndex(segment)
            ? segment
            : segmentToKey(segment),
        ),
      };
      // mdoc claims path pointers start with the namespace (OID4VCI 1.0 Appendix C.2).
      if (field.namespace) {
        metadata.path = [field.namespace, ...metadata.path];
      }

      if (typeof field.mandatory === "boolean") {
        metadata.mandatory = field.mandatory;
      }

      if (field.display && field.display.length > 0) {
        metadata.display = field.display;
      }

      return metadata;
    });
}

function buildLeafSchema(field: ClaimFieldDefinition): JsonSchema {
  const schema: JsonSchema = {
    ...sanitizeConstraints(field.constraints),
    type: field.type
  };
  if (field.format) {
    schema.format = field.format;
  }

  const title = getDisplayTitle(field.display);
  if (title) {
    schema.title = title;
  }
  return schema;
}

function addRequired(parent: JsonSchema, key: string): void {
  if (!Array.isArray(parent.required)) {
    parent.required = [];
  }
  if (!parent.required.includes(key)) {
    parent.required.push(key);
  }
}

export function buildJsonSchema(fields: ClaimFieldDefinition[]): JsonSchema {
  const root: JsonSchema = {
    $schema: JSON_SCHEMA_DRAFT_2020_12,
    type: "object",
    properties: {},
  };

  for (const field of flattenFields(fields)) {
    if (field.path.length === 0) {
      continue;
    }

    const parent = ensureSchemaNode(root, field.path.slice(0, -1));
    const leafSegment = field.path.at(-1);

    const leafSchema = buildLeafSchema(field);

    if (isArrayPathSegment(leafSegment ?? null)) {
      if (parent.type !== "array") {
        parent.type = "array";
      }

      const existingItems =
        parent.items && typeof parent.items === "object" && !Array.isArray(parent.items)
          ? (parent.items as JsonSchema)
          : undefined;

      parent.items = existingItems
        ? mergeLeafSchema(existingItems, leafSchema)
        : leafSchema;

      continue;
    }

    const leafKey = segmentToKey(leafSegment ?? "");
    parent.properties ??= {};

    // If a child field already registered this key as an intermediate node
    // (via ensureSchemaNode), merge to preserve the nested properties instead
    // of overwriting them with a bare { type: "object" }.
    const existing = getOwn<JsonSchema>(parent.properties, leafKey);
    setOwn(
      parent.properties,
      leafKey,
      existing && typeof existing === "object" && !Array.isArray(existing)
        ? mergeLeafSchema(existing, leafSchema)
        : leafSchema,
    );

    if (field.mandatory) {
      addRequired(parent, leafKey);
    }
  }

  return root;
}

/**
 * The mdoc namespace of a field: its own, else the first segment of a nested
 * path, as in the backend.
 */
function getFieldNamespace(field: ClaimFieldDefinition): string | undefined {
  if (field.namespace) {
    return field.namespace;
  }

  const firstPathSegment = field.path.at(0);
  return typeof firstPathSegment === "string" && field.path.length > 1
    ? firstPathSegment
    : undefined;
}

/** The path of a field's value within its namespace: without a leading namespace segment. */
function namespaceRelativePath(
  field: ClaimFieldDefinition,
  namespace: string,
): Segment[] {
  return field.path.length > 0 && segmentToKey(field.path[0] ?? "") === namespace
    ? field.path.slice(1)
    : field.path;
}

/**
 * The default values of the fields per mdoc namespace.
 * @param defaultNamespace the namespace of fields that name none, as in
 *   {@link buildClaimsMetadata}; without it their defaults are left out.
 */
export function buildClaimsByNamespace(
  fields: ClaimFieldDefinition[],
  defaultNamespace?: string,
): Record<string, Record<string, unknown>> {
  const byNamespace: Record<string, Record<string, unknown>> = {};

  for (const field of flattenFields(withDefaultNamespace(fields, defaultNamespace))) {
    const namespace = getFieldNamespace(field);
    if (!namespace || !Object.prototype.hasOwnProperty.call(field, "defaultValue")) {
      continue;
    }

    let namespaceTarget = getOwn<Record<string, unknown>>(byNamespace, namespace);
    if (!namespaceTarget) {
      namespaceTarget = {};
      setOwn(byNamespace, namespace, namespaceTarget);
    }

    const normalizedPath = namespaceRelativePath(field, namespace);
    if (normalizedPath.length === 0) {
      continue;
    }

    setValueAtPath(namespaceTarget, normalizedPath, field.defaultValue);
  }

  return byNamespace;
}

/**
 * Everything derived from the fields.
 * @param defaultNamespace for `mso_mdoc`, the namespace of the docType
 *   ({@link mdocDefaultNamespace}), so `claimsMetadata` and
 *   `claimsByNamespace` match what the backend publishes and issues.
 */
export function deriveRuntimeArtifacts(
  fields: ClaimFieldDefinition[],
  defaultNamespace?: string,
): {
  claims: Record<string, unknown>;
  disclosureFrame?: Record<string, unknown>;
  claimsMetadata: ClaimMetadata[];
  schema: JsonSchema;
  claimsByNamespace: Record<string, Record<string, unknown>>;
} {
  return {
    claims: buildClaims(fields),
    disclosureFrame: buildDisclosureFrame(fields),
    claimsMetadata: buildClaimsMetadata(fields, defaultNamespace),
    schema: buildJsonSchema(fields),
    claimsByNamespace: buildClaimsByNamespace(fields, defaultNamespace),
  };
}

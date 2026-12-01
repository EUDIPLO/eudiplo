import { createHash } from "node:crypto";
import { canonicalJson } from "@eudiplo/config-format/event-register.js";

/**
 * `sha-256:` followed by the lowercase hex SHA-256 of a value: of a string's
 * UTF-8 bytes, of a byte array as is, otherwise of its RFC 8785 JSON. Values
 * that are not JSON (such as `Date` or `Map`) go through `JSON.stringify`
 * first. Used to record claims, configurations and credentials in the event
 * register without their content.
 */
export function digestOf(value: unknown): string {
    const hash = createHash("sha256");
    if (typeof value === "string") hash.update(value, "utf8");
    else if (value instanceof Uint8Array) hash.update(value);
    else hash.update(canonicalJson(toJson(value)), "utf8");
    return `sha-256:${hash.digest("hex")}`;
}

function toJson(value: unknown): unknown {
    if (value === undefined) return null;
    return JSON.parse(JSON.stringify(value) ?? "null");
}

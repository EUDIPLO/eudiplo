import { createHash } from "node:crypto";
import type {
    SubjectBindingDecision,
    SubjectBindingFieldRecord,
    SubjectBindingFieldResult,
    SubjectBindingOutcome,
    SubjectBindingRecord,
    SubjectBindingStage,
} from "../../../../session/domain/subject-binding-record.js";
import type {
    SubjectBindingNormalization,
    SubjectBindingRule,
} from "../schemas/subject-binding.schema.js";

/** The presented credential the rule compares, as stored on the session. */
interface PresentedCredential {
    id?: string;
    values: Record<string, unknown>[];
}

/**
 * Compares the source claims with the presented credential as the rule says.
 * Pure: the record carries digests of the normalised values, never the values.
 * @param presented - `session.credentials`: one entry per credential query ID,
 * `values` holding the disclosed claims of each matching credential.
 */
export function evaluateSubjectBinding(input: {
    rule: SubjectBindingRule;
    presented: unknown;
    claims: Record<string, unknown> | undefined;
    sessionId: string;
    credentialConfigurationId: string;
    stage: SubjectBindingStage;
    now: Date;
}): SubjectBindingRecord {
    const { rule, sessionId } = input;
    const credential = selectPresentedCredential(
        input.presented,
        rule.credentialQueryId,
    );
    const claims = input.claims ?? {};

    const fields = rule.fields.map((field): SubjectBindingFieldRecord => {
        const normalize = field.normalize ?? [];
        const sourceValue = comparable(
            readPath(claims, field.source),
            normalize,
        );
        const presentedValues = (credential?.values ?? [undefined]).map(
            (values) =>
                comparable(
                    values ? readPath(values, field.presented) : undefined,
                    normalize,
                ),
        );
        const result = fieldResult(sourceValue, presentedValues);
        const record: SubjectBindingFieldRecord = {
            presented: field.presented,
            source: field.source,
            result,
        };
        const presentedValue = presentedValues.find((v) => v !== undefined);
        if (presentedValue !== undefined)
            record.presentedDigest = digest(sessionId, presentedValue);
        if (sourceValue !== undefined)
            record.sourceDigest = digest(sessionId, sourceValue);
        return record;
    });

    const outcome = outcomeOf(fields.map((f) => f.result));
    return {
        credentialConfigurationId: input.credentialConfigurationId,
        stage: input.stage,
        outcome,
        action: actionFor(rule, outcome),
        ...(credential?.id ? { credentialQueryId: credential.id } : {}),
        checkedAt: input.now.toISOString(),
        fields,
    };
}

/** Error reason naming the source claims that differed or were missing, never their values. */
export function subjectBindingReason(record: SubjectBindingRecord): string {
    const failed = record.fields.filter((f) => f.result !== "match");
    const names = failed.map((f) =>
        f.result === "mismatch"
            ? formatPath(f.source)
            : `${formatPath(f.source)} (${f.result})`,
    );
    const label = OUTCOME_LABELS[record.outcome];
    return names.length > 0 ? `${label}: ${names.join(", ")}` : label;
}

const OUTCOME_LABELS: Record<SubjectBindingOutcome, string> = {
    match: "Subject binding matched",
    mismatch: "Subject binding mismatch",
    incomplete: "Subject binding incomplete",
};

/**
 * The check refused issuance (configured action `reject`). The message is
 * the outcome only, since it reaches the wallet: naming the differing claims
 * would tell a holder which attributes of another person equal their own.
 * {@link subjectBindingReason} names them for the operator.
 */
export class SubjectBindingRejected extends Error {
    readonly code: string;
    constructor(readonly record: SubjectBindingRecord) {
        super(OUTCOME_LABELS[record.outcome]);
        this.name = "SubjectBindingRejected";
        this.code = `subject_binding_${record.outcome}`;
    }
}

/**
 * The source answer does not name the session it was requested for: it is
 * missing although the credential configuration has a subject-binding rule,
 * or it names another session.
 */
export class SubjectBindingSessionMismatch extends Error {
    constructor(message: string) {
        super(message);
        this.name = "SubjectBindingSessionMismatch";
    }
}

/**
 * Checks the session ID a source answer carries.
 * @param required - true when the configuration has a subject-binding rule
 * @throws SubjectBindingSessionMismatch
 */
export function assertSourceSession(
    sessionId: string,
    sourceSession: string | undefined,
    required: boolean,
): void {
    if (sourceSession === undefined) {
        if (required)
            throw new SubjectBindingSessionMismatch(
                "The claim source answer does not carry the session ID, which a credential configuration with subjectBinding requires",
            );
        return;
    }
    if (sourceSession !== sessionId)
        throw new SubjectBindingSessionMismatch(
            "The claim source answer is for another session",
        );
}

function selectPresentedCredential(
    presented: unknown,
    credentialQueryId: string | undefined,
): PresentedCredential | undefined {
    if (!Array.isArray(presented)) return undefined;
    const entries = presented.filter(
        (entry): entry is Record<string, unknown> =>
            typeof entry === "object" && entry !== null,
    );
    // Without a query ID, only an unambiguous presentation is compared.
    const onlyEntry = entries.length === 1 ? entries[0] : undefined;
    const entry =
        credentialQueryId === undefined
            ? onlyEntry
            : entries.find((e) => e.id === credentialQueryId);
    if (!entry) return undefined;
    const rawValues = Array.isArray(entry.values)
        ? entry.values
        : [entry.values];
    const values = rawValues.filter(isRecord);
    if (values.length === 0) return undefined;
    return {
        ...(typeof entry.id === "string" ? { id: entry.id } : {}),
        values,
    };
}

function fieldResult(
    source: string | undefined,
    presented: Array<string | undefined>,
): SubjectBindingFieldResult {
    if (presented.includes(undefined)) return "missing_presented";
    if (source === undefined) return "missing_source";
    return presented.every((v) => v === source) ? "match" : "mismatch";
}

function outcomeOf(
    results: SubjectBindingFieldResult[],
): SubjectBindingOutcome {
    if (results.includes("mismatch")) return "mismatch";
    if (results.some((r) => r !== "match")) return "incomplete";
    return "match";
}

function actionFor(
    rule: SubjectBindingRule,
    outcome: SubjectBindingOutcome,
): SubjectBindingDecision {
    switch (outcome) {
        case "match":
            return rule.onMatch ?? "issue";
        case "mismatch":
            return rule.onMismatch ?? "reject";
        case "incomplete":
            return rule.onIncomplete ?? "reject";
    }
}

function readPath(
    root: Record<string, unknown>,
    path: Array<string | number>,
): unknown {
    let current: unknown = root;
    for (const segment of path) {
        if (typeof segment === "number") {
            if (!Array.isArray(current)) return undefined;
            current = current[segment];
        } else {
            if (!isRecord(current) || !Object.hasOwn(current, segment))
                return undefined;
            current = current[segment];
        }
    }
    return current;
}

/**
 * The value as a string ready for comparison, or undefined when it is missing
 * (absent, null or an empty string after normalisation).
 */
export function comparable(
    value: unknown,
    normalize: readonly SubjectBindingNormalization[],
): string | undefined {
    if (value === undefined || value === null) return undefined;
    let text: string;
    if (typeof value === "string") text = value;
    else if (
        typeof value === "number" ||
        typeof value === "boolean" ||
        typeof value === "bigint"
    )
        text = String(value);
    else if (value instanceof Date)
        text = Number.isNaN(value.getTime()) ? "" : value.toISOString();
    else text = JSON.stringify(value);

    text = text.normalize("NFC");
    if (normalize.includes("date")) {
        const date = parseCalendarDate(text);
        if (date !== undefined) return date;
    }
    if (normalize.includes("diacritics"))
        text = text.normalize("NFD").replace(/\p{M}/gu, "").normalize("NFC");
    if (normalize.includes("whitespace"))
        text = text.trim().replace(/\s+/gu, " ");
    if (normalize.includes("case")) text = text.toLowerCase();
    return text === "" ? undefined : text;
}

/**
 * The calendar date of a value in YYYY-MM-DD, YYYYMMDD, DD.MM.YYYY or an
 * ISO 8601 date-time (its date part, without time zone conversion), as
 * YYYY-MM-DD; undefined for anything else or an impossible date.
 */
function parseCalendarDate(text: string): string | undefined {
    const parts = calendarDateParts(text.trim());
    if (!parts) return undefined;
    const [year, month, day] = parts;
    const date = new Date(Date.UTC(year, month - 1, day));
    if (
        date.getUTCFullYear() !== year ||
        date.getUTCMonth() !== month - 1 ||
        date.getUTCDate() !== day
    )
        return undefined;
    return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](.+))?$/u;
const ISO_TIME = /^[\d:.]+(?:Z|[+-]\d{2}:?\d{2})?$/u;
const BASIC_DATE = /^(\d{4})(\d{2})(\d{2})$/u;
const DOTTED_DATE = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/u;

/** Year, month and day of a date in one of the supported layouts. */
function calendarDateParts(
    value: string,
): [number, number, number] | undefined {
    const iso = ISO_DATE.exec(value) ?? BASIC_DATE.exec(value);
    if (iso) {
        // The time of an ISO 8601 date-time is checked, then ignored.
        if (iso[4] !== undefined && !ISO_TIME.test(iso[4])) return undefined;
        return [Number(iso[1]), Number(iso[2]), Number(iso[3])];
    }
    const dotted = DOTTED_DATE.exec(value);
    if (dotted)
        return [Number(dotted[3]), Number(dotted[2]), Number(dotted[1])];
    return undefined;
}

function digest(sessionId: string, value: string): string {
    return createHash("sha256")
        .update(`${sessionId}\u0000${value}`, "utf8")
        .digest("base64url");
}

function formatPath(path: Array<string | number>): string {
    return path.map(String).join(".");
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

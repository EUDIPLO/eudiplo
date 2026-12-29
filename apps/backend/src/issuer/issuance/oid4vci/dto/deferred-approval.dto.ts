import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { createZodDto } from "nestjs-zod";
import { z } from "zod";
import { SubjectBindingRecordDto } from "../../../../session/dto/subject-binding-record.dto.js";
import {
    DEFERRED_REJECTION_REASON_CODES,
    type DeferredRejectionReason,
} from "../domain/deferred-approval.js";
import { DeferredTransactionStatus } from "../domain/deferred-transaction-status.js";

const MAX_TEXT_LENGTH = 2000;
/** Transactions live 24 hours; a year bounds the age filters generously. */
const MAX_AGE = 366 * 24 * 3600;

/** "true" and "false" as booleans; anything else is left for z.boolean() to refuse. */
function parseBooleanText(value: unknown): unknown {
    if (value === "true") return true;
    if (value === "false") return false;
    return value;
}

const booleanQuery = z.preprocess(parseBooleanText, z.boolean());

const DeferredTransactionQuerySchema = z
    .object({
        status: z.enum(DeferredTransactionStatus).optional(),
        awaitingApproval: booleanQuery
            .refine((value) => value, {
                message: "awaitingApproval only takes true",
            })
            .optional(),
        credentialConfigurationId: z.string().trim().min(1).max(255).optional(),
        minAgeSeconds: z.coerce.number().int().min(0).max(MAX_AGE).optional(),
        maxAgeSeconds: z.coerce.number().int().min(0).max(MAX_AGE).optional(),
        page: z.coerce.number().int().min(1).default(1),
        pageSize: z.coerce.number().int().min(1).max(100).default(25),
    })
    .strict()
    .refine((query) => !(query.awaitingApproval && query.status), {
        path: ["status"],
        message: "awaitingApproval selects pending transactions; omit status",
    })
    .refine(
        (query) =>
            query.minAgeSeconds === undefined ||
            query.maxAgeSeconds === undefined ||
            query.minAgeSeconds <= query.maxAgeSeconds,
        {
            path: ["maxAgeSeconds"],
            message: "maxAgeSeconds must not be smaller than minAgeSeconds",
        },
    );

/** Query of `GET /issuer/deferred`. */
export class DeferredTransactionQueryDto extends createZodDto(
    DeferredTransactionQuerySchema,
) {
    @ApiPropertyOptional({
        enum: DeferredTransactionStatus,
        description: "Only transactions in this status",
    })
    declare status?: DeferredTransactionStatus;

    @ApiPropertyOptional({
        type: Boolean,
        description:
            "Only pending transactions whose dataset waits for approval (`true`); not combined with `status`",
    })
    declare awaitingApproval?: boolean;

    @ApiPropertyOptional({
        description: "Only transactions of this credential configuration",
    })
    declare credentialConfigurationId?: string;

    @ApiPropertyOptional({
        type: Number,
        minimum: 0,
        maximum: MAX_AGE,
        description: "Only transactions created at least this many seconds ago",
    })
    declare minAgeSeconds?: number;

    @ApiPropertyOptional({
        type: Number,
        minimum: 0,
        maximum: MAX_AGE,
        description: "Only transactions created at most this many seconds ago",
    })
    declare maxAgeSeconds?: number;

    @ApiPropertyOptional({
        description: "Page number (1-based)",
        default: 1,
        minimum: 1,
    })
    page: number = 1;

    @ApiPropertyOptional({
        description: "Number of transactions per page",
        default: 25,
        minimum: 1,
        maximum: 100,
    })
    pageSize: number = 25;
}

const ApproveDeferredSchema = z
    .object({
        datasetDigest: z.string().trim().min(1).max(128),
    })
    .strict();

/** Body of `POST /issuer/deferred/{transactionId}/approve`. */
export class ApproveDeferredDto extends createZodDto(ApproveDeferredSchema) {
    @ApiProperty({
        description:
            "The `datasetDigest` of the transaction the approver reviewed. The approval is refused with 409 when the dataset changed since.",
    })
    declare datasetDigest: string;
}

const RejectDeferredSchema = z
    .object({
        reason: z.enum(DEFERRED_REJECTION_REASON_CODES),
        text: z.string().trim().max(MAX_TEXT_LENGTH).optional(),
    })
    .strict();

/** Body of `POST /issuer/deferred/{transactionId}/reject`. */
export class RejectDeferredDto extends createZodDto(RejectDeferredSchema) {
    @ApiProperty({
        enum: DEFERRED_REJECTION_REASON_CODES,
        description:
            "Coded reason of the rejection. The wallet receives `credential_request_denied` with a fixed description of the reason.",
    })
    declare reason: DeferredRejectionReason;

    @ApiPropertyOptional({
        maxLength: MAX_TEXT_LENGTH,
        description:
            "Optional explanation, recorded with the decision in the audit log. Not sent to the wallet.",
    })
    declare text?: string;
}

/** One approval given to a transaction. */
export class DeferredApprovalDto {
    @ApiProperty({
        description: "Who approved: `user:<subject>` or `client:<client ID>`",
    })
    approver!: string;

    @ApiPropertyOptional({ description: "Display name of the approver" })
    approverDisplay?: string;

    @ApiProperty({ description: "When the approval was given (ISO 8601)" })
    approvedAt!: string;

    @ApiProperty({ description: "The dataset digest that was approved" })
    datasetDigest!: string;
}

/** Outcome of the checks before the transaction was deferred. */
export class DeferredChecksDto {
    @ApiProperty({
        enum: ["verified", "not_required"],
        description:
            "A key proof was verified, or the configuration needs none",
    })
    keyProof!: "verified" | "not_required";

    @ApiProperty({
        enum: ["verified", "none"],
        description: "The key proof carried a verified key attestation",
    })
    keyAttestation!: "verified" | "none";

    @ApiProperty({
        enum: ["verified", "none"],
        description: "The token request carried an accepted wallet attestation",
    })
    walletAttestation!: "verified" | "none";

    @ApiProperty({
        enum: ["verified", "none"],
        description:
            "A presentation, for example of a PID, was verified during issuance",
    })
    presentation!: "verified" | "none";
}

/** A deferred transaction as the approval queue shows it. */
export class DeferredTransactionDto {
    @ApiProperty({ description: "The transaction ID the wallet polls with" })
    transactionId!: string;

    @ApiProperty({ description: "The issuance session of the transaction" })
    sessionId!: string;

    @ApiProperty({ description: "The requested credential configuration" })
    credentialConfigurationId!: string;

    @ApiProperty({ enum: DeferredTransactionStatus })
    status!: DeferredTransactionStatus;

    @ApiProperty({
        description:
            "Whether the transaction holds a dataset that still needs approvals",
    })
    awaitingApproval!: boolean;

    @ApiPropertyOptional({
        description:
            "SHA-256 (base64url) of the canonical dataset: configuration, claims, their end of validity when one was given, and holder key. Approve with this value.",
        nullable: true,
    })
    datasetDigest?: string | null;

    @ApiProperty({
        description: "Approvals needed: 0 (no approval), 1, or 2 (four eyes)",
    })
    approvalsRequired!: number;

    @ApiProperty({ type: [DeferredApprovalDto] })
    approvals!: DeferredApprovalDto[];

    @ApiPropertyOptional({ type: DeferredChecksDto, nullable: true })
    checks?: DeferredChecksDto | null;

    @ApiPropertyOptional({
        enum: DEFERRED_REJECTION_REASON_CODES,
        nullable: true,
    })
    rejectionReason?: DeferredRejectionReason | null;

    @ApiPropertyOptional({
        description: "Explanation recorded with the rejection",
        nullable: true,
    })
    rejectionText?: string | null;

    @ApiPropertyOptional({
        description: "Who rejected: `user:<subject>` or `client:<client ID>`",
        nullable: true,
    })
    decidedBy?: string | null;

    @ApiPropertyOptional({
        description:
            "Why the transaction failed or was rejected. The wallet receives it as error_description, limited to the characters OpenID4VCI allows there",
        nullable: true,
    })
    errorMessage?: string | null;

    @ApiProperty({ type: String, format: "date-time" })
    createdAt!: Date;

    @ApiProperty({ type: String, format: "date-time" })
    expiresAt!: Date;
}

/** A transaction with the claims of its dataset. */
export class DeferredTransactionDetailDto extends DeferredTransactionDto {
    @ApiPropertyOptional({
        type: "object",
        additionalProperties: true,
        nullable: true,
        description:
            "The claims to be issued once approved; null while the transaction waits for claims or after it was decided",
    })
    claims?: Record<string, unknown> | null;

    @ApiPropertyOptional({
        type: String,
        format: "date-time",
        nullable: true,
        description:
            "When the claims stop being valid, as the claim source or the completion gave it (`valid_until`); the credential expires then at the latest",
    })
    claimsValidUntil?: Date | null;

    @ApiPropertyOptional({
        type: () => SubjectBindingRecordDto,
        nullable: true,
        description:
            "The latest subject-binding check of this credential configuration on the session, without claim values. With the action `defer`, the claims wait for approval because of it.",
    })
    subjectBinding?: SubjectBindingRecordDto | null;
}

/** One page of deferred transactions. */
export class DeferredTransactionPageDto {
    @ApiProperty({ type: [DeferredTransactionDto] })
    items!: DeferredTransactionDto[];

    @ApiProperty({ description: "Number of transactions matching the filters" })
    total!: number;
}

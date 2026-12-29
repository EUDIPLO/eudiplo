import {
    BadRequestException,
    Body,
    ConflictException,
    Controller,
    Get,
    HttpCode,
    HttpStatus,
    Logger,
    NotFoundException,
    Param,
    ParseUUIDPipe,
    Post,
    Query,
    ServiceUnavailableException,
} from "@nestjs/common";
import { ApiBody, ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import type { AuditLogRequestMeta } from "../../../audit-log/audit-log.service.js";
import {
    AuditMeta,
    resolveAuditActor,
} from "../../../audit-log/audit-log-context.util.js";
import { Role } from "../../../auth/roles/role.enum.js";
import { Secured } from "../../../auth/secure.decorator.js";
import { Token, TokenPayload } from "../../../auth/token.decorator.js";
import { CredentialSigningFailed } from "../../configuration/credentials/domain/credential-signing-failed.js";
import { CredentialOutlivesSigningCertificate } from "../../configuration/credentials/domain/signing-certificate-coverage.js";
import { SubjectBindingSessionMismatch } from "../../configuration/credentials/domain/subject-binding.js";
import {
    CompleteDeferredCredential,
    CompletedClaimsNoLongerValid,
} from "./application/complete-deferred-credential.js";
import {
    ApproveDeferredCredential,
    RejectDeferredCredential,
} from "./application/decide-deferred-credential.js";
import { FailDeferredCredential } from "./application/fail-deferred-credential.js";
import {
    GetDeferredTransaction,
    ListDeferredTransactions,
} from "./application/list-deferred-transactions.js";
import {
    DeferredApprovalRefused,
    DeferredTransactionChanged,
} from "./domain/deferred-approval.js";
import { DeferredTransactionStatus } from "./domain/deferred-transaction-status.js";
import {
    CompleteDeferredDto,
    DeferredOperationResponse,
    FailDeferredDto,
} from "./dto/complete-deferred.dto.js";
import {
    ApproveDeferredDto,
    DeferredTransactionDetailDto,
    DeferredTransactionDto,
    DeferredTransactionPageDto,
    DeferredTransactionQueryDto,
    RejectDeferredDto,
} from "./dto/deferred-approval.dto.js";

/** A transaction as the use cases return it. */
type DeferredTransactionData = Omit<
    NonNullable<Awaited<ReturnType<GetDeferredTransaction["execute"]>>>,
    "subjectBinding"
>;

/** The body message of the 503 for a failed signing call. */
const SIGNING_FAILED_MESSAGE =
    "The credential could not be signed; the transaction stays pending. Send the request again.";
const SIGNING_FAILED_RESPONSE = `The KMS or CSC provider failed to sign the credential; nothing was issued. Message: "${SIGNING_FAILED_MESSAGE}"`;

const signingLogger = new Logger("DeferredCredentialSigning");

@ApiTags("Issuer")
@Secured([Role.IssuanceOffer])
@Controller("issuer/deferred")
export class DeferredController {
    constructor(
        private readonly completeDeferredCredential: CompleteDeferredCredential,
        private readonly failDeferredCredential: FailDeferredCredential,
        private readonly listDeferredTransactions: ListDeferredTransactions,
        private readonly getDeferredTransaction: GetDeferredTransaction,
        private readonly approveDeferredCredential: ApproveDeferredCredential,
        private readonly rejectDeferredCredential: RejectDeferredCredential,
    ) {}

    @ApiOperation({
        summary: "List deferred credential transactions",
        description:
            "Lists the tenant's deferred transactions, newest first, with the outcome of the checks before deferral and the digest of the dataset waiting for approval. A client limited by allowedIssuanceConfigs sees only the transactions of those configurations.",
    })
    @ApiResponse({ status: 200, type: DeferredTransactionPageDto })
    @Secured([Role.IssuanceApprove, Role.IssuanceOffer])
    @Get()
    async list(
        @Query() query: DeferredTransactionQueryDto,
        @Token() user: TokenPayload,
    ): Promise<DeferredTransactionPageDto> {
        const { items, total } = await this.listDeferredTransactions.execute({
            tenantId: user.entity!.id,
            status: query.status,
            awaitingApproval: query.awaitingApproval,
            credentialConfigurationId: query.credentialConfigurationId,
            minAgeSeconds: query.minAgeSeconds,
            maxAgeSeconds: query.maxAgeSeconds,
            limit: query.pageSize,
            offset: (query.page - 1) * query.pageSize,
            allowedCredentialConfigurationIds:
                user.client?.allowedIssuanceConfigs,
        });
        return { items: items.map(toDto), total };
    }

    @ApiOperation({
        summary: "Get a deferred credential transaction",
        description:
            "Returns one transaction with the claims of the dataset that waits for approval, so the approver can review them, and the latest subject-binding check of its credential configuration on the session (digests only).",
    })
    @ApiResponse({ status: 200, type: DeferredTransactionDetailDto })
    @ApiResponse({
        status: 404,
        description:
            "No transaction with this ID in the tenant, or one of a credential configuration outside the client's allowedIssuanceConfigs",
    })
    @Secured([Role.IssuanceApprove, Role.IssuanceOffer])
    @Get(":transactionId")
    async get(
        @Param("transactionId", new ParseUUIDPipe()) transactionId: string,
        @Token() user: TokenPayload,
    ): Promise<DeferredTransactionDetailDto> {
        const transaction = await this.getDeferredTransaction.execute({
            tenantId: user.entity!.id,
            transactionId,
            allowedCredentialConfigurationIds:
                user.client?.allowedIssuanceConfigs,
        });
        if (!transaction) throw notFound(transactionId);
        return {
            ...toDto(transaction),
            claims: transaction.claims ?? null,
            claimsValidUntil: transaction.claimsValidUntil ?? null,
            subjectBinding: transaction.subjectBinding,
        };
    }

    @ApiOperation({
        summary: "Approve a deferred credential transaction",
        description:
            "Approves the dataset of a pending transaction, named by its digest. The approval that completes the required number (one, or two with the four-eyes rule) issues the credential; an earlier one leaves the transaction pending. Each approval is recorded in the audit log.",
    })
    @ApiBody({ type: ApproveDeferredDto })
    @ApiResponse({ status: 200, type: DeferredTransactionDto })
    @ApiResponse({
        status: 404,
        description:
            "No pending transaction with this ID in the tenant, or one of a credential configuration outside the client's allowedIssuanceConfigs",
    })
    @ApiResponse({
        status: 409,
        description:
            "The caller approved this transaction already, created the offer and would give the second approval, or has a token that names neither a user nor a client; the digest is not the one of the current dataset; the transaction holds no dataset that waits for approval or changed concurrently; or the credential would outlive its signing certificate (the approval is withdrawn)",
    })
    @ApiResponse({
        status: 503,
        description: `${SIGNING_FAILED_RESPONSE} The approval is withdrawn.`,
    })
    @Secured([Role.IssuanceApprove])
    @HttpCode(HttpStatus.OK)
    @Post(":transactionId/approve")
    async approve(
        @Param("transactionId", new ParseUUIDPipe()) transactionId: string,
        @Body() body: ApproveDeferredDto,
        @Token() user: TokenPayload,
        @AuditMeta() requestMeta: AuditLogRequestMeta,
    ): Promise<DeferredTransactionDto> {
        const transaction = await this.approveDeferredCredential
            .execute({
                tenantId: user.entity!.id,
                transactionId,
                datasetDigest: body.datasetDigest,
                actor: resolveAuditActor(user),
                allowedCredentialConfigurationIds:
                    user.client?.allowedIssuanceConfigs,
                requestId: requestMeta?.requestId,
            })
            .catch(toDecisionHttpError);
        if (!transaction) throw notFound(transactionId);
        return toDto(transaction);
    }

    @ApiOperation({
        summary: "Reject a deferred credential transaction",
        description:
            "Rejects a pending transaction with a coded reason and optional text. The wallet receives credential_request_denied with the reason's description; the decision is recorded in the audit log.",
    })
    @ApiBody({ type: RejectDeferredDto })
    @ApiResponse({ status: 200, type: DeferredTransactionDto })
    @ApiResponse({
        status: 404,
        description:
            "No pending transaction with this ID in the tenant, or one of a credential configuration outside the client's allowedIssuanceConfigs",
    })
    @ApiResponse({
        status: 409,
        description:
            "The transaction was decided concurrently, or the token names neither a user nor a client",
    })
    @Secured([Role.IssuanceApprove])
    @HttpCode(HttpStatus.OK)
    @Post(":transactionId/reject")
    async reject(
        @Param("transactionId", new ParseUUIDPipe()) transactionId: string,
        @Body() body: RejectDeferredDto,
        @Token() user: TokenPayload,
        @AuditMeta() requestMeta: AuditLogRequestMeta,
    ): Promise<DeferredTransactionDto> {
        const transaction = await this.rejectDeferredCredential
            .execute({
                tenantId: user.entity!.id,
                transactionId,
                reason: body.reason,
                text: body.text || undefined,
                actor: resolveAuditActor(user),
                allowedCredentialConfigurationIds:
                    user.client?.allowedIssuanceConfigs,
                requestId: requestMeta?.requestId,
            })
            .catch(toDecisionHttpError);
        if (!transaction) throw notFound(transactionId);
        return toDto(transaction);
    }

    /**
     * Complete a deferred credential transaction by providing the claims.
     * This will generate the credential and mark it as ready for retrieval.
     *
     * @param transactionId The transaction ID returned when issuance was deferred
     * @param body The claims to include in the credential
     * @param user The authenticated user
     * @returns The updated transaction status
     */
    @ApiOperation({
        summary: "Complete a deferred credential transaction",
        description:
            "Completes a pending deferred credential transaction by providing the claims. " +
            "The credential will be generated and marked as ready for wallet retrieval, " +
            "unless the credential configuration requires approval: then the claims are checked and stored as the dataset to approve, and the transaction stays pending.",
    })
    @ApiBody({
        type: CompleteDeferredDto,
        examples: {
            example: {
                summary: "Complete with claims",
                value: {
                    claims: {
                        given_name: "John",
                        family_name: "Doe",
                        birthdate: "1990-01-15",
                    },
                },
            },
        },
    })
    @ApiResponse({
        status: 200,
        description:
            "Transaction completed; marked as failed when the attestations' status maintenance period ended or the subjectBinding check rejected the claims; or still pending with the claims waiting for approval, when the credential configuration requires approval or the subjectBinding check deferred them",
        type: DeferredOperationResponse,
    })
    @ApiResponse({
        status: 404,
        description:
            "No transaction with this ID in the tenant, or one of a credential configuration outside the client's allowedIssuanceConfigs",
    })
    @ApiResponse({
        status: 400,
        description:
            "`session` is not the transaction's session, or is missing although the credential configuration has a subjectBinding rule; or `valid_until`, rounded down to the hour, is not in the future. The transaction stays pending.",
    })
    @ApiResponse({
        status: 409,
        description:
            "The transaction changed at the same moment (retry), or the credential would be valid longer than its signing certificate chain. The transaction stays pending.",
    })
    @ApiResponse({
        status: 503,
        description: SIGNING_FAILED_RESPONSE,
    })
    @HttpCode(HttpStatus.OK)
    @Post(":transactionId/complete")
    async completeDeferred(
        @Param("transactionId") transactionId: string,
        @Body() body: CompleteDeferredDto,
        @Token() user: TokenPayload,
    ): Promise<DeferredOperationResponse> {
        const transaction = await this.completeDeferredCredential
            .execute({
                tenantId: user.entity!.id,
                transactionId,
                claims: body.claims,
                session: body.session,
                validUntil: body.valid_until
                    ? new Date(body.valid_until)
                    : undefined,
                allowedCredentialConfigurationIds:
                    user.client?.allowedIssuanceConfigs,
            })
            .catch((error: unknown) => {
                // A fault of the issuer's configuration that a rotation or a
                // shorter lifeTime repairs: the transaction stays pending and
                // the caller is told what to change, so it can complete the
                // transaction again afterwards.
                if (
                    error instanceof CredentialOutlivesSigningCertificate ||
                    error instanceof DeferredTransactionChanged
                ) {
                    throw new ConflictException(error.message);
                }
                // The claims name another session, or none although the
                // configuration checks the subject binding; or they are no
                // longer valid.
                if (
                    error instanceof SubjectBindingSessionMismatch ||
                    error instanceof CompletedClaimsNoLongerValid
                ) {
                    throw new BadRequestException(error.message);
                }
                throw toSigningFailedHttpError(error);
            });

        if (!transaction) {
            throw new NotFoundException(
                `Deferred transaction not found: ${transactionId}`,
            );
        }

        return {
            transactionId: transaction.transactionId,
            status: transaction.status,
            // Failed instead of issued when the attestations' status
            // maintenance period ended while the transaction was pending.
            message: completionMessage(transaction),
        };
    }

    /**
     * Fail a deferred credential transaction.
     * The wallet will receive an error when it tries to retrieve the credential.
     *
     * @param transactionId The transaction ID returned when issuance was deferred
     * @param body Optional error message
     * @param user The authenticated user
     * @returns The updated transaction status
     */
    @ApiOperation({
        summary: "Fail a deferred credential transaction",
        description:
            "Marks a deferred credential transaction as failed. " +
            "The wallet will receive a credential_request_denied error, with this message as error_description (characters OpenID4VCI does not allow there are replaced with a space), when attempting retrieval.",
    })
    @ApiBody({
        type: FailDeferredDto,
        examples: {
            example: {
                summary: "Fail with error message",
                value: {
                    error: "Identity verification failed",
                },
            },
        },
    })
    @ApiResponse({
        status: 200,
        description: "Transaction marked as failed",
        type: DeferredOperationResponse,
    })
    @ApiResponse({
        status: 404,
        description:
            "No transaction with this ID in the tenant, or one of a credential configuration outside the client's allowedIssuanceConfigs",
    })
    @HttpCode(HttpStatus.OK)
    @Post(":transactionId/fail")
    async failDeferred(
        @Param("transactionId") transactionId: string,
        @Body() body: FailDeferredDto,
        @Token() user: TokenPayload,
    ): Promise<DeferredOperationResponse> {
        const transaction = await this.failDeferredCredential.execute({
            tenantId: user.entity!.id,
            transactionId,
            errorMessage: body.error,
            allowedCredentialConfigurationIds:
                user.client?.allowedIssuanceConfigs,
        });

        if (!transaction) {
            throw new NotFoundException(
                `Deferred transaction not found: ${transactionId}`,
            );
        }

        return {
            transactionId: transaction.transactionId,
            status: transaction.status,
            message: body.error || "Transaction marked as failed",
        };
    }
}

function completionMessage(transaction: DeferredTransactionData): string {
    if (transaction.status === DeferredTransactionStatus.Failed)
        return transaction.errorMessage ?? "The credential could not be issued";
    if (transaction.status === DeferredTransactionStatus.Pending)
        return "Claims stored; the credential is issued once the transaction is approved";
    return "Credential generated and ready for retrieval";
}

function notFound(transactionId: string): NotFoundException {
    return new NotFoundException(
        `Deferred transaction not found: ${transactionId}`,
    );
}

function toDecisionHttpError(error: unknown): never {
    // Refusals of the approval rules are conflicts with the transaction's
    // state, not missing rights: a 403 would make clients renew their token.
    if (error instanceof DeferredApprovalRefused)
        throw new ConflictException(error.message);
    if (
        error instanceof DeferredTransactionChanged ||
        error instanceof CredentialOutlivesSigningCertificate
    )
        throw new ConflictException(error.message);
    throw toSigningFailedHttpError(error);
}

/**
 * A failed signing call leaves the transaction pending; the caller can try
 * again. The signing service's error is logged, not returned.
 */
function toSigningFailedHttpError(error: unknown): unknown {
    if (!(error instanceof CredentialSigningFailed)) return error;
    signingLogger.error(error.logMessage);
    return new ServiceUnavailableException(SIGNING_FAILED_MESSAGE);
}

function toDto(transaction: DeferredTransactionData): DeferredTransactionDto {
    const approvals = transaction.approvals ?? [];
    const approvalsRequired = transaction.approvalsRequired ?? 0;
    return {
        transactionId: transaction.transactionId,
        sessionId: transaction.sessionId,
        credentialConfigurationId: transaction.credentialConfigurationId,
        status: transaction.status,
        awaitingApproval:
            transaction.status === DeferredTransactionStatus.Pending &&
            approvalsRequired > 0 &&
            !!transaction.datasetDigest &&
            approvals.length < approvalsRequired,
        datasetDigest: transaction.datasetDigest ?? null,
        approvalsRequired,
        approvals,
        checks: transaction.checks ?? null,
        rejectionReason: transaction.rejectionReason ?? null,
        rejectionText: transaction.rejectionText ?? null,
        decidedBy: transaction.decidedBy ?? null,
        errorMessage: transaction.errorMessage ?? null,
        createdAt: transaction.createdAt as Date,
        expiresAt: transaction.expiresAt,
    };
}

import {
    BadRequestException,
    Body,
    Controller,
    Delete,
    ForbiddenException,
    Get,
    HttpCode,
    HttpStatus,
    Param,
    Patch,
    Post,
    Query,
} from "@nestjs/common";
import {
    ApiBadRequestResponse,
    ApiConflictResponse,
    ApiCreatedResponse,
    ApiForbiddenResponse,
    ApiNoContentResponse,
    ApiNotFoundResponse,
    ApiOkResponse,
    ApiOperation,
    ApiParam,
    ApiTags,
} from "@nestjs/swagger";
import type { AuditLogRequestMeta } from "../../audit-log/audit-log.service.js";
import {
    AuditMeta,
    resolveAuditActor,
} from "../../audit-log/audit-log-context.util.js";
import { Audited, resultField } from "../../audit-log/audited.decorator.js";
import { effectiveRoles, Role } from "../../auth/roles/role.enum.js";
import { Secured } from "../../auth/secure.decorator.js";
import { Token, TokenPayload } from "../../auth/token.decorator.js";
import { freeStatusIndexes } from "./domain/free-status-indexes.js";
import { CreateStatusListDto } from "./dto/create-status-list.dto.js";
import {
    StatusListPublicationDto,
    StatusListPublicationQueryDto,
} from "./dto/status-list-publication.dto.js";
import {
    ReconcileStatusListsDto,
    ReconcileStatusListsResponseDto,
} from "./dto/status-list-reconcile.dto.js";
import { StatusListResponseDto } from "./dto/status-list-response.dto.js";
import { UpdateStatusListDto } from "./dto/update-status-list.dto.js";
import { StatusListEntity } from "./entities/status-list.entity.js";
import { StatusListService } from "./status-list.service.js";
import { StatusListPublicationHistoryService } from "./status-list-publication-history.service.js";
import { StatusListReconcileService } from "./status-list-reconcile.service.js";

/**
 * Controller for managing status lists.
 * Allows creating, listing, updating, and deleting status lists.
 */
@ApiTags("status-lists")
@Controller("status-lists")
@Secured([Role.Issuances])
export class StatusListManagementController {
    constructor(
        private readonly statusListService: StatusListService,
        private readonly publicationHistory: StatusListPublicationHistoryService,
        private readonly reconcileService: StatusListReconcileService,
    ) {}

    /**
     * Convert a StatusListEntity to a response DTO.
     */
    private toResponseDto(entity: StatusListEntity): StatusListResponseDto {
        const free = freeStatusIndexes(entity).length;
        return {
            id: entity.id,
            tenantId: entity.tenantId,
            credentialConfigurationId: entity.credentialConfigurationId,
            keyChainId: entity.keyChainId,
            bits: entity.bits,
            capacity: entity.elements.length,
            usedEntries: entity.elements.length - free,
            availableEntries: free,
            uri: this.statusListService.listUri(entity, "jwt"),
            cwtUri: this.statusListService.listUri(entity, "cwt"),
            publication: {
                pending: entity.publicationPending,
                publishedAt: entity.publishedAt ?? null,
                attempts: entity.publicationAttempts,
                retryAt: entity.publicationRetryAt ?? null,
                error: entity.publicationError ?? null,
            },
            createdAt: entity.createdAt,
            expiresAt: entity.expiresAt,
        };
    }

    /**
     * Get all status lists for the tenant.
     */
    @Secured([Role.IssuanceRead])
    @Get()
    @ApiOperation({
        summary: "List all status lists",
        description:
            "Returns all status lists for the tenant, including their capacity and usage.",
    })
    @ApiOkResponse({
        description: "List of status lists",
        type: [StatusListResponseDto],
    })
    async getLists(
        @Token() token: TokenPayload,
    ): Promise<StatusListResponseDto[]> {
        const lists = await this.statusListService.getLists(token.entity!.id);
        return lists.map((list) => this.toResponseDto(list));
    }

    /**
     * Get a specific status list by ID.
     */
    @Secured([Role.IssuanceRead])
    @Get(":listId")
    @ApiOperation({
        summary: "Get a status list",
        description: "Returns details for a specific status list.",
    })
    @ApiParam({
        name: "listId",
        description: "The status list ID",
    })
    @ApiOkResponse({
        description: "The status list",
        type: StatusListResponseDto,
    })
    async getList(
        @Token() token: TokenPayload,
        @Param("listId") listId: string,
    ): Promise<StatusListResponseDto> {
        const list = await this.statusListService.getListById(
            token.entity!.id,
            listId,
        );
        return this.toResponseDto(list);
    }

    /**
     * The publication history of a status list.
     */
    // The records are events of the event register, which audit:read reads.
    @Secured([Role.AuditRead])
    @Get(":listId/publications")
    @ApiOperation({
        summary: "List the publications of a status list",
        description:
            "Every token pair the list published, newest first, from the `status_list.published` events of the event register: when, why, the digests of the JWT and the CWT as served, and the status change events they include. Page with `beforeSequence` set to the last sequence of the previous page.",
    })
    @ApiParam({
        name: "listId",
        description: "The status list ID",
    })
    @ApiOkResponse({
        description: "The publications, newest first",
        type: [StatusListPublicationDto],
    })
    @ApiNotFoundResponse({ description: "Status list not found" })
    async getPublications(
        @Token() token: TokenPayload,
        @Param("listId") listId: string,
        @Query() query: StatusListPublicationQueryDto,
    ): Promise<StatusListPublicationDto[]> {
        await this.statusListService.assertListExists(token.entity!.id, listId);
        return this.publicationHistory.history(token.entity!.id, listId, {
            limit: query.limit,
            beforeSequence: query.beforeSequence,
        });
    }

    /**
     * Create a new status list.
     */
    @Post()
    @Audited("status_list_created", {
        objectId: resultField("id"),
        bodyFields: true,
    })
    @ApiOperation({
        summary: "Create a status list",
        description:
            "Creates a new status list. Optionally bind it to a specific credential configuration and/or certificate.",
    })
    @ApiCreatedResponse({
        description: "The created status list",
        type: StatusListResponseDto,
    })
    async createList(
        @Token() token: TokenPayload,
        @Body() dto: CreateStatusListDto,
    ): Promise<StatusListResponseDto> {
        const list = await this.statusListService.createNewList(
            token.entity!.id,
            {
                credentialConfigurationId: dto.credentialConfigurationId,
                keyChainId: dto.keyChainId,
                bits: dto.bits,
                capacity: dto.capacity,
            },
        );
        return this.toResponseDto(list);
    }

    /**
     * Reconcile the tenant's status lists with the event register.
     */
    // Re-applies revocations, like POST /session/revoke.
    @Secured([Role.CredentialStatus])
    @Post("reconcile")
    @HttpCode(HttpStatus.OK)
    @ApiOperation({
        summary: "Reconcile status lists with the event register",
        description:
            "Compares each status list with the latest `credential.status_changed` event per entry in the event register and re-applies revocations and suspensions the lists lack, for example after a database restore, then signs the changed lists again. A revoked entry is never changed and a credential is never reinstated. Indexes of credentials the register records as issued are taken off the free entries. Each changed list is recorded as `status_list.reconciled` in the register and `status_list_reconciled` in the audit log. With `dryRun`, nothing is changed. `expectedHead`, `exportedChanges` and `exportedIssued` (from an export of the register taken before the restore) require `tenant:admin`. Runs for every tenant at startup unless `STATUS_LIST_RECONCILE_ON_STARTUP` is false. Refused for a client limited to some credential configurations, since it changes the lists of all of them.",
    })
    @ApiOkResponse({ type: ReconcileStatusListsResponseDto })
    @ApiBadRequestResponse({
        description:
            "An invalid body, or `exportTenantId` names another tenant than the caller's",
    })
    @ApiForbiddenResponse({
        description:
            "The client is limited to some credential configurations (`allowedIssuanceConfigs`), or `expectedHead`, `exportedChanges` or `exportedIssued` was given without `tenant:admin`",
    })
    async reconcile(
        @Token() token: TokenPayload,
        @Body() dto: ReconcileStatusListsDto,
        @AuditMeta() requestMeta: AuditLogRequestMeta,
    ): Promise<ReconcileStatusListsResponseDto> {
        if (token.client?.allowedIssuanceConfigs != null) {
            throw new ForbiddenException(
                "A client limited to some credential configurations cannot reconcile the status lists of the tenant.",
            );
        }
        const tenantId = token.entity!.id;
        // EUDIPLO cannot verify an export, and the register's hashes are
        // audit data: both are for tenant administrators.
        if (
            (dto.expectedHead || dto.exportedChanges || dto.exportedIssued) &&
            !effectiveRoles(token.roles).includes(Role.TenantAdmin)
        ) {
            throw new ForbiddenException(
                "expectedHead, exportedChanges and exportedIssued require the tenant:admin role.",
            );
        }
        if (
            dto.exportTenantId !== undefined &&
            dto.exportTenantId !== tenantId
        ) {
            throw new BadRequestException(
                `The export is of tenant ${dto.exportTenantId}, not of the caller's tenant.`,
            );
        }
        const { tenantId: _tenantId, ...report } =
            await this.reconcileService.reconcile(tenantId, {
                dryRun: dto.dryRun,
                expectedHead: dto.expectedHead,
                exportedChanges: dto.exportedChanges,
                exportedIssued: dto.exportedIssued,
                actor: resolveAuditActor(token),
                requestId: requestMeta.requestId,
            });
        return report;
    }

    /**
     * Update a status list's configuration.
     */
    @Patch(":listId")
    @Audited("status_list_updated", {
        objectId: ({ params }) => params.listId,
        bodyFields: true,
    })
    @ApiOperation({
        summary: "Update a status list",
        description:
            "Update a status list's credential configuration binding and/or certificate.",
    })
    @ApiParam({
        name: "listId",
        description: "The status list ID",
    })
    @ApiOkResponse({
        description: "The updated status list",
        type: StatusListResponseDto,
    })
    async updateList(
        @Token() token: TokenPayload,
        @Param("listId") listId: string,
        @Body() dto: UpdateStatusListDto,
    ): Promise<StatusListResponseDto> {
        const list = await this.statusListService.updateList(
            token.entity!.id,
            listId,
            {
                credentialConfigurationId: dto.credentialConfigurationId,
                keyChainId: dto.keyChainId,
            },
        );
        return this.toResponseDto(list);
    }

    /**
     * Delete a status list.
     * Only allowed if no credentials are using it.
     */
    @Delete(":listId")
    @Audited("status_list_deleted", {
        objectId: ({ params }) => params.listId,
    })
    @HttpCode(HttpStatus.NO_CONTENT)
    @ApiOperation({
        summary: "Delete a status list",
        description:
            "Delete a status list. Only allowed if no credentials are using it.",
    })
    @ApiParam({
        name: "listId",
        description: "The status list ID",
    })
    @ApiNoContentResponse({
        description: "Status list deleted successfully",
    })
    @ApiNotFoundResponse({ description: "Status list not found" })
    @ApiConflictResponse({
        description:
            "Credentials issued with the status list still use it; the message gives their number",
    })
    async deleteList(
        @Token() token: TokenPayload,
        @Param("listId") listId: string,
    ): Promise<void> {
        await this.statusListService.deleteList(token.entity!.id, listId);
    }
}

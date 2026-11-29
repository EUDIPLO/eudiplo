import {
    Controller,
    Get,
    Header,
    Param,
    ParseIntPipe,
    Query,
} from "@nestjs/common";
import { ApiQuery, ApiResponse, ApiTags } from "@nestjs/swagger";
import {
    PUBLIC_VERSIONS_PAGE_SIZE,
    TrustListService,
} from "../trustlist.service.js";

/** The media type of a signed list, as its self pointer names it. */
const LIST_MEDIA_TYPE = "application/jwt";

/**
 * Public controller for accessing trust lists
 */
@ApiTags("Issuer")
@Controller("issuers/:tenantId/trust-list/:id")
export class TrustListPublicController {
    /**
     * Creates an instance of TrustListPublicController.
     * @param trustListService
     */
    constructor(private readonly trustListService: TrustListService) {}

    /**
     * Returns the JWT of the trust list
     * @param tenantId
     * @param id
     * @returns
     */
    @Get()
    @Header("Content-Type", LIST_MEDIA_TYPE)
    @ApiResponse({
        status: 404,
        description: "The tenant has no trust list with this ID",
    })
    getTrustListJwt(
        @Param("tenantId") tenantId: string,
        @Param("id") id: string,
    ) {
        return this.trustListService.getJwt(tenantId, id);
    }

    /**
     * Lists the previous versions of the trust list, newest first, each with
     * the URL of its signed JWT (ETSI TS 119 602 Tables D.1 and E.1 b)
     */
    @Get("versions")
    @ApiQuery({
        name: "before",
        required: false,
        type: Number,
        description: `Only versions with a lower sequence number: the next page after one that ends at this number. A page holds at most ${PUBLIC_VERSIONS_PAGE_SIZE} versions.`,
    })
    @ApiResponse({
        status: 404,
        description: "The tenant has no trust list with this ID",
    })
    getTrustListVersions(
        @Param("tenantId") tenantId: string,
        @Param("id") id: string,
        @Query("before", new ParseIntPipe({ optional: true }))
        before?: number,
    ) {
        return this.trustListService.getPublicVersions(tenantId, id, before);
    }

    /**
     * Returns the signed JWT of a previous version of the trust list
     */
    @Get("versions/:sequenceNumber")
    @Header("Content-Type", LIST_MEDIA_TYPE)
    @ApiResponse({
        status: 400,
        description: "The sequence number is no integer",
    })
    @ApiResponse({
        status: 404,
        description: "The trust list has no previous version with this number",
    })
    getTrustListVersionJwt(
        @Param("tenantId") tenantId: string,
        @Param("id") id: string,
        @Param("sequenceNumber", ParseIntPipe) sequenceNumber: number,
    ) {
        return this.trustListService.getPublicVersionJwt(
            tenantId,
            id,
            sequenceNumber,
        );
    }
}

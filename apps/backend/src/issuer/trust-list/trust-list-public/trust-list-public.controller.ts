import { Controller, Get, Param, ParseIntPipe } from "@nestjs/common";
import { ApiResponse, ApiTags } from "@nestjs/swagger";
import { TrustListService } from "../trustlist.service.js";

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
    @ApiResponse({
        status: 404,
        description: "The tenant has no trust list with this ID",
    })
    getTrustListVersions(
        @Param("tenantId") tenantId: string,
        @Param("id") id: string,
    ) {
        return this.trustListService.getPublicVersions(tenantId, id);
    }

    /**
     * Returns the signed JWT of a previous version of the trust list
     */
    @Get("versions/:sequenceNumber")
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

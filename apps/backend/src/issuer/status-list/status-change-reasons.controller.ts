import { Controller, Get, Inject } from "@nestjs/common";
import { ApiOkResponse, ApiOperation, ApiTags } from "@nestjs/swagger";
import { Role } from "../../auth/roles/role.enum.js";
import { Secured } from "../../auth/secure.decorator.js";
import {
    STATUS_LIST_SETTINGS,
    type StatusListSettings,
} from "./status-list-settings.js";

/** The reason codes a status change may carry, for forms that offer them. */
@ApiTags("Session")
@Controller("status-change-reasons")
@Secured([Role.CredentialStatus])
export class StatusChangeReasonsController {
    constructor(
        @Inject(STATUS_LIST_SETTINGS)
        private readonly settings: StatusListSettings,
    ) {}

    @Get()
    @ApiOperation({
        summary: "List the reason codes of status changes",
        description:
            "The reason codes `POST /session/revoke`, `POST /session/revoke-by-reference` and bulk revocations accept, as configured with `STATUS_CHANGE_REASONS`, in their configured order.",
    })
    @ApiOkResponse({ type: [String] })
    list(): string[] {
        return [...this.settings.statusChangeReasons];
    }
}

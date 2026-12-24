import { EVENT_OUTCOMES } from "@eudiplo/config-format/event-register.js";
import { ApiProperty } from "@nestjs/swagger";

/** One event of the register, as stored and hashed. */
export class RegisterEventResponseDto {
    @ApiProperty({ description: "Unique ID of the event (UUID)" })
    eventId!: string;

    @ApiProperty()
    tenantId!: string;

    @ApiProperty({
        description:
            "Position in the tenant's register, 1, 2, 3, ... without gaps",
    })
    sequence!: number;

    @ApiProperty({
        description:
            "When the event was recorded, UTC (`YYYY-MM-DDTHH:mm:ss.sssZ`)",
    })
    timestamp!: string;

    @ApiProperty({ type: String, nullable: true })
    sessionId!: string | null;

    @ApiProperty({
        type: String,
        nullable: true,
        description:
            "The caller's reference of the session (`reference` of the offer request), if any; always null in events recorded with `EVENT_REGISTER_REFERENCE=false`",
    })
    reference!: string | null;

    @ApiProperty({ description: "Event type, such as `credential.signed`" })
    type!: string;

    @ApiProperty({ enum: EVENT_OUTCOMES })
    outcome!: "success" | "failure";

    @ApiProperty({
        type: String,
        nullable: true,
        description:
            "Why the step failed, as a general text that leaves out causes which can quote a request",
    })
    reason!: string | null;

    @ApiProperty({
        type: "object",
        additionalProperties: true,
        nullable: true,
        description: "Identifiers, outcomes and digests of the event type",
    })
    details!: Record<string, unknown> | null;

    @ApiProperty({ description: "Hash of the tenant's previous event (hex)" })
    prevHash!: string;

    @ApiProperty({
        description:
            "SHA-256 (hex) of the RFC 8785 JSON of all other members of the event",
    })
    hash!: string;
}

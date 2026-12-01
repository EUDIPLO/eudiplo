import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

export class EventChainProblemDto {
    @ApiProperty({
        description:
            "Sequence of the event that failed, or the one expected there",
    })
    sequence!: number;

    @ApiProperty({
        enum: [
            "hash_mismatch",
            "prev_hash_mismatch",
            "sequence_gap",
            "tenant_mismatch",
            "malformed",
        ],
    })
    problem!:
        | "hash_mismatch"
        | "prev_hash_mismatch"
        | "sequence_gap"
        | "tenant_mismatch"
        | "malformed";

    @ApiProperty()
    message!: string;
}

/** Result of checking the hash chain of the tenant's event register. */
export class EventChainVerificationDto {
    @ApiProperty({
        description: "Whether every checked event is intact and linked",
    })
    valid!: boolean;

    @ApiProperty({ description: "Number of events checked" })
    count!: number;

    @ApiProperty({ type: Number, nullable: true })
    firstSequence!: number | null;

    @ApiProperty({ type: Number, nullable: true })
    lastSequence!: number | null;

    @ApiProperty({
        type: String,
        nullable: true,
        description: "`prevHash` of the first checked event",
    })
    firstPrevHash!: string | null;

    @ApiProperty({
        type: String,
        nullable: true,
        description: "`hash` of the last checked event",
    })
    headHash!: string | null;

    @ApiPropertyOptional({
        type: EventChainProblemDto,
        description: "The first problem found; checking stops there",
    })
    error?: EventChainProblemDto;
}

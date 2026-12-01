import { ApiProperty } from "@nestjs/swagger";

/** What a status change by reference covered. */
export class StatusChangeResultDto {
    @ApiProperty({
        description:
            "Sessions the covered credentials were issued in, including deleted ones.",
    })
    sessions!: number;

    @ApiProperty({ description: "Credentials (status entries) covered." })
    credentials!: number;

    @ApiProperty({
        description:
            "Credentials whose status changed; the others had the requested status already.",
    })
    changed!: number;

    @ApiProperty({
        description:
            "IDs of the sessions the covered credentials were issued in.",
        type: [String],
    })
    sessionIds!: string[];
}

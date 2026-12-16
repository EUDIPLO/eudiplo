import { ApiProperty } from "@nestjs/swagger";

/** What differs between the error bodies built with {@link CodedErrorBody}. */
export interface CodedErrorBodyOptions<C extends string> {
    /** The single `errorCode` of the body. */
    code: C;
    /** What the code means. */
    description: string;
    /** Example of the request path. */
    path: string;
    /** Example of the response time. */
    timestamp: string;
}

/**
 * Base class of a 409 error body that `AllExceptionsFilter` answers with a
 * stable code: `statusCode`, `timestamp`, `path`, `errorCode` and `code`, the
 * deprecated name of `errorCode` until 12.0. Extend it and add the body's own
 * members, such as `message` and `references`.
 */
export function CodedErrorBody<C extends string>(
    options: CodedErrorBodyOptions<C>,
) {
    class CodedErrorBodyDto {
        @ApiProperty({ description: "HTTP status code.", example: 409 })
        statusCode!: number;

        @ApiProperty({
            description: "Time of the response.",
            example: options.timestamp,
        })
        timestamp!: string;

        @ApiProperty({
            description: "Path of the request.",
            example: options.path,
        })
        path!: string;

        @ApiProperty({ enum: [options.code], description: options.description })
        errorCode!: C;

        @ApiProperty({
            enum: [options.code],
            deprecated: true,
            description: "Same as `errorCode`; sent until 12.0.",
        })
        code!: C;
    }
    return CodedErrorBodyDto;
}

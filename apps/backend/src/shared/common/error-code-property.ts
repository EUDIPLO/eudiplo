import type { ApiPropertyOptions } from "@nestjs/swagger";

/** Swagger options of an error body's `errorCode`, a single stable code. */
export function errorCodeProperty(
    code: string,
    description: string,
): ApiPropertyOptions {
    return { enum: [code], description };
}

/** Swagger options of `code`, the deprecated name of `errorCode` until 12.0. */
export function deprecatedCodeProperty(code: string): ApiPropertyOptions {
    return {
        enum: [code],
        deprecated: true,
        description: "Same as `errorCode`; sent until 12.0.",
    };
}

import { z } from "zod";

/** Exact redirect URIs: absolute and without a fragment (RFC 6749 Section 3.1.2). */
export const WalletInitiatedRedirectUrisSchema = z
    .array(
        z.string().refine((uri) => URL.canParse(uri) && !uri.includes("#"), {
            message: "Must be an absolute URI without a fragment",
        }),
    )
    .min(1)
    .max(100);

import { z } from "zod";
import { MAX_CLIENT_SCOPES } from "../domain/oidc-client.js";
import { MAX_SUBJECT_CLAIMS } from "../domain/presented-claims.js";

const OidcClientScopeSchema = z
    .object({
        scope: z
            .string()
            .min(1)
            .describe(
                "Scope the client requests next to `openid`. Letters, digits and `_.:-`, at most 64 characters; `openid` is reserved.",
            ),
        presentationConfigId: z
            .string()
            .min(1)
            .describe(
                "Presentation config that verifies a sign-in with this scope. It must not define transaction data.",
            ),
    })
    .strict()
    .describe("A scope of the client and the presentation config behind it.");

const name = z.string().min(1).max(200).describe("Display name of the client.");
const redirectUris = z
    .array(z.string().min(1))
    .min(1)
    .max(20)
    .describe(
        "Redirect URIs, matched exactly. HTTPS is required; HTTP only for localhost.",
    );
const profile = z
    .enum(["secure", "basic"])
    .describe(
        "`secure` requires a pushed authorization request (PAR); `basic` also accepts the parameters at the authorization endpoint directly.",
    );
const scopes = z
    .array(OidcClientScopeSchema)
    .max(MAX_CLIENT_SCOPES)
    .describe(
        "Scopes the client may request, each with one presentation config.",
    );

const subjectPath = z.string().min(1).max(200);
const subject = z
    .object({
        credentialId: z
            .string()
            .min(1)
            .describe(
                "ID of the credential query (DCQL) that holds the claims.",
            ),
        claim: subjectPath
            .optional()
            .describe(
                "Dot-separated path to the claim, e.g. `personal_administrative_number`. A string or number. Set this or `claims`.",
            ),
        claims: z
            .array(subjectPath)
            .min(2)
            .max(MAX_SUBJECT_CLAIMS)
            .refine((paths) => new Set(paths).size === paths.length, {
                message: "claims must not repeat a path",
            })
            .optional()
            .describe(
                "Dot-separated paths to several claims that only together identify a user, e.g. `given_name`, `family_name`, `birthdate`, `place_of_birth.locality`. Each a string or number; hashed in this order. The presentation configs of all scopes must request them. Set this or `claim`.",
            ),
    })
    .strict()
    .refine(
        (value) => (value.claim === undefined) !== (value.claims === undefined),
        {
            message: "subject needs either claim or claims, not both",
        },
    )
    .nullable()
    .describe(
        "Claims that identify a user across sign-ins. `sub` becomes a hash of them, the same for each sign-in of that user with this client; a sign-in whose presentation lacks one of them fails. Without it, `sub` is new for every sign-in.",
    );
const claimsFrom = z
    .string()
    .min(1)
    .max(200)
    .nullable()
    .describe(
        "ID of a credential query (DCQL) whose claims are also put at the top level of the ID token, next to `credentials`, so a relying party can map `given_name` directly. The token's own claims (`iss`, `sub`, `aud` and so on) are never replaced. A query that was not presented adds nothing.",
    );

const requireSameDevice = z
    .boolean()
    .describe(
        "Accept only same-device sign-ins: the wallet must return the holder to the browser that started the sign-in, otherwise the sign-in fails with `access_denied`. Unlike `acr_values` in the request, this also holds for the `basic` profile, where the browser carries the parameters. The sign-in page then shows no QR code.",
    );

export const CreateOidcClientSchema = z
    .object({
        name,
        redirectUris,
        profile: profile.default("secure"),
        scopes: scopes.default([]),
        subject: subject.optional(),
        claimsFrom: claimsFrom.optional(),
        requireSameDevice: requireSameDevice.default(false),
    })
    .strict()
    .describe("Payload for creating an OpenID Connect client.");

export const UpdateOidcClientSchema = z
    .object({
        name: name.optional(),
        redirectUris: redirectUris.optional(),
        profile: profile.optional(),
        scopes: scopes.optional(),
        subject: subject.optional(),
        claimsFrom: claimsFrom.optional(),
        requireSameDevice: requireSameDevice.optional(),
    })
    .strict()
    .describe(
        "Payload for changing an OpenID Connect client. Scopes are replaced as a whole.",
    );

export const UpdateOidcClientSecretSchema = z
    .object({
        expiresAt: z.iso
            .datetime({ offset: true })
            .nullable()
            .describe(
                "Moment from which the secret is refused, or null to keep it valid.",
            ),
    })
    .strict()
    .describe("Payload for changing a client secret.");

export type CreateOidcClient = z.infer<typeof CreateOidcClientSchema>;
export type UpdateOidcClient = z.infer<typeof UpdateOidcClientSchema>;
export type UpdateOidcClientSecret = z.infer<
    typeof UpdateOidcClientSecretSchema
>;

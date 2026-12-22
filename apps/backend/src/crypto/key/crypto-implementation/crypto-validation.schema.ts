import Joi from "joi";
import { DEFAULT_CERTIFICATE_SUBJECT } from "../domain/certificate-subject-defaults.js";

export const CRYPTO_VALIDATION_SCHEMA = Joi.object({
    CRYPTO_TOLERANCE: Joi.number()
        .default(5)
        .description("Clock tolerance in seconds for JWT verification")
        .meta({ group: "crypto", order: 20 }),
    KEY_CHAIN_PRIVATE_KEY_EXPORT: Joi.boolean()
        .default(false)
        .description(
            "Whether the API exports the private keys of key chains held in the database (`db` provider): `GET /api/key-chain/{id}/export` and the `KeyChain` document of `GET /api/config-bundles/resources/KeyChain/{id}/document`. Off, the export of such a key chain is refused with 403 and its document has `keySource` `required` with the public key, as in a bundle export. Turn it on only for tests or to restore an internal chain on another instance. Keys of an external KMS never leave it",
        )
        .meta({ group: "crypto", order: 33 }),
    CERTIFICATE_SUBJECT_COUNTRY: Joi.string()
        .pattern(/^[A-Z]{2}$/, "two uppercase letters")
        .empty("")
        .default(DEFAULT_CERTIFICATE_SUBJECT.country)
        .description(
            "Country (`C`) in the subject of the certificates EUDIPLO creates, as two uppercase letters. Under a CA that names a country, a document signer certificate takes that one instead. Applies to certificates created afterwards, of every tenant",
        )
        .meta({ group: "crypto", order: 40 }),
    CERTIFICATE_SUBJECT_ORGANIZATION: Joi.string()
        .trim()
        .max(64)
        .allow("")
        .optional()
        .description(
            "Organization (`O`) in the subject of the certificates EUDIPLO creates, at most 64 characters. Unset, they name no organization. Applies to certificates created afterwards, of every tenant",
        )
        .meta({ group: "crypto", order: 41 }),
});

import Joi from "joi";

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
});

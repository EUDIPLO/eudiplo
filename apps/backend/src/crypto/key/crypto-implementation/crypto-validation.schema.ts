import Joi from "joi";

export const CRYPTO_VALIDATION_SCHEMA = Joi.object({
    CRYPTO_TOLERANCE: Joi.number()
        .default(5)
        .description("Clock tolerance in seconds for JWT verification")
        .meta({ group: "crypto", order: 20 }),
    KMS_TENANT_FILES: Joi.string()
        .optional()
        .allow("")
        .description(
            "Comma-separated absolute paths of files on the backend's host that tenant `kms.json` files may name: the `library` of a `pkcs11` provider and the mTLS `certFile`, `keyFile` and `caFile` of an `http` provider. Every tenant file may name every listed file. Empty: a tenant `kms.json` can hold neither a `pkcs11` provider nor mTLS authentication",
        )
        .meta({ group: "crypto", order: 31 }),
    KMS_TENANT_AWS_DEFAULT_CREDENTIALS: Joi.boolean()
        .default(false)
        .description(
            "Whether tenant `kms.json` files may hold `aws-kms` providers without `accessKeyId` and `secretAccessKey`. Such a provider calls AWS KMS with the AWS identity of the backend (IAM role, IRSA, `AWS_*` variables). Every tenant file may hold one, but only the operator can add it: the API accepts no new one",
        )
        .meta({ group: "crypto", order: 32 }),
    KEY_CHAIN_PRIVATE_KEY_EXPORT: Joi.boolean()
        .default(false)
        .description(
            "Whether the API exports the private keys of key chains held in the database (`db` provider): `GET /api/key-chain/{id}/export` and the `KeyChain` document of `GET /api/config-bundles/resources/KeyChain/{id}/document`. Off, the export of such a key chain is refused with 403 and its document has `keySource` `required` with the public key, as in a bundle export. Turn it on only for tests or to restore an internal chain on another instance. Keys of an external KMS never leave it",
        )
        .meta({ group: "crypto", order: 33 }),
});

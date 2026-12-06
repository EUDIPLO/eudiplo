/**
 * The operator setting that lets the API give out the private keys of key
 * chains held in the database (`db` provider). Off by default: the API does
 * not return secrets. It is meant for tests and for moving an internal chain
 * to another instance.
 */
export const KEY_CHAIN_PRIVATE_KEY_EXPORT = "KEY_CHAIN_PRIVATE_KEY_EXPORT";

/** Why an export of a database-held private key is refused. */
export const PRIVATE_KEY_EXPORT_DISABLED = `The private key of this key chain is held in the database, and this instance does not export private keys. The operator can allow it with ${KEY_CHAIN_PRIVATE_KEY_EXPORT}=true.`;

/**
 * Whether the settings allow exporting the private keys of database-held key
 * chains. Only the validated boolean `true` allows it.
 */
export function privateKeyExportAllowed(settings: {
    get(name: string): unknown;
}): boolean {
    return settings.get(KEY_CHAIN_PRIVATE_KEY_EXPORT) === true;
}

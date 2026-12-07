import { Injectable } from "@nestjs/common";

/**
 * Opens once the tenants' 10.x `kms.json` files are imported at startup
 * (KmsTenantFileMigrationService). Work that starts on its own at startup
 * and uses tenant providers, such as the key rotation check, waits for it:
 * before the import, a key chain on a provider of the file would resolve to
 * a global provider with the same `id`, or to none.
 */
@Injectable()
export class KmsTenantImportGate {
    private open!: () => void;
    readonly opened = new Promise<void>((resolve) => {
        this.open = resolve;
    });

    /** Called once the import ran, also when it failed. */
    markImported(): void {
        this.open();
    }
}

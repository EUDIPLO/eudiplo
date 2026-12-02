import type { BitsPerStatus } from "@owf/token-status-list";

export const STATUS_LIST_SETTINGS = Symbol("STATUS_LIST_SETTINGS");

export interface StatusListSettings {
    publicUrl: string;
    statusCapacity: number;
    statusBits: BitsPerStatus;
    /** The reason codes a status change may carry (`STATUS_CHANGE_REASONS`). */
    statusChangeReasons: readonly string[];
}

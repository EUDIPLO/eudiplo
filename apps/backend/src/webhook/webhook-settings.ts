export const WEBHOOK_SETTINGS = Symbol("WEBHOOK_SETTINGS");

export interface WebhookSettings {
    retryWindowMs: number;
    retentionMs: number;
    deliveryIntervalMs: number;
}

import type { SessionRetentionDto, UpdateSessionConfigDto } from '@eudiplo/sdk-core';
import { errorCodeOf } from '../utils/error-message';
import { joinList } from '../utils/join-list';

/**
 * A session setting by which data can be removed sooner. The settings apply to
 * the sessions of both sides, so without `tenant:admin` the backend refuses a
 * change that shortens one of them with `403 RETENTION_SHORTENED`.
 */
export type RetentionSetting =
  'ttlSeconds' | 'cleanupMode' | 'evidenceRetentionSeconds' | 'logRetentionSeconds';

/** In the order of the form. */
const SETTING_LABELS: Record<RetentionSetting, string> = {
  ttlSeconds: 'the session TTL',
  cleanupMode: 'the cleanup mode',
  evidenceRetentionSeconds: 'the evidence retention',
  logRetentionSeconds: 'the session log retention',
};

const SETTINGS = Object.keys(SETTING_LABELS) as RetentionSetting[];

/**
 * The settings a `403 RETENTION_SHORTENED` names, in the order of the form;
 * empty for any other error.
 */
export function shortenedSettingsOf(error: unknown): RetentionSetting[] {
  if (errorCodeOf(error) !== 'RETENTION_SHORTENED') return [];
  const { settings } = error as { settings?: unknown };
  const named = Array.isArray(settings) ? settings : [];
  return SETTINGS.filter((setting) => named.includes(setting));
}

/**
 * The settings by which `update` certainly removes data sooner than the
 * settings `inEffect` (the tenant's values, else the global defaults): a period
 * below the one in effect, or Full Delete where sessions are anonymized. The
 * backend judges the same way (`retentionShortenedBy`).
 *
 * A stored value that the update removes with `null` is not listed: the global
 * default that replaces it is not known here, so only the backend can tell.
 */
export function settingsShortenedBy(
  update: UpdateSessionConfigDto,
  inEffect: SessionRetentionDto
): RetentionSetting[] {
  const below = (value: number | null | undefined, current: number | null) =>
    typeof value === 'number' && value < (current ?? Number.POSITIVE_INFINITY);
  const shortened: Record<RetentionSetting, boolean> = {
    ttlSeconds: below(update.ttlSeconds, inEffect.ttlSeconds),
    cleanupMode: update.cleanupMode === 'full' && inEffect.cleanupMode === 'anonymize',
    evidenceRetentionSeconds: below(
      update.evidenceRetentionSeconds,
      inEffect.evidenceRetentionSeconds
    ),
    // null keeps the logs until their session is deleted.
    logRetentionSeconds: below(update.logRetentionSeconds, inEffect.logRetentionSeconds),
  };
  return SETTINGS.filter((setting) => shortened[setting]);
}

/** "the session TTL and the cleanup mode". */
export function settingNames(settings: readonly RetentionSetting[]): string {
  return joinList(settings.map((setting) => SETTING_LABELS[setting]));
}

/** Said above the form to a caller who changes the settings without `tenant:admin`. */
export const ROLE_LIMIT_NOTICE =
  'Your role can keep data longer, not remove it sooner. A period shorter than the one in effect, Full Delete where sessions are anonymized, and Reset to Defaults when a global default is shorter than a stored setting need the tenant:admin role, because the settings apply to issuance and presentation sessions alike.';

/** Why a change that removes data sooner is not the caller's to make. */
const NEEDS_TENANT_ADMIN =
  'Removing data sooner needs the tenant:admin role, because the settings apply to issuance and presentation sessions alike.';

/**
 * What to tell a caller without `tenant:admin` whose save or reset would
 * remove data sooner by `settings`, before the request or after its `403`.
 */
export function retentionRefusal(
  action: 'save' | 'reset',
  settings: readonly RetentionSetting[]
): string {
  const names = settingNames(settings);
  return action === 'save'
    ? `Not saved: the change to ${names} removes data sooner than the settings in effect. ${NEEDS_TENANT_ADMIN}`
    : `Not reset: the global default of ${names} removes data sooner than the stored settings. ${NEEDS_TENANT_ADMIN}`;
}

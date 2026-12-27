/**
 * The settings the schema of a resource allows but its edit form cannot hold, so that JSON View
 * names them instead of dropping them silently. A setting left at null is not named: an export
 * writes every setting that is not set that way.
 */
export type SettingsNotInForm = (settings: Record<string, any>) => string[];

const present = (settings: Record<string, any>, names: string[]) =>
  names.filter((name) => (settings[name] ?? null) !== null);

const list = (value: unknown): any[] => (Array.isArray(value) ? value : []);

/** The clock skew the backend stores without the setting, which every export therefore has. */
const DEFAULT_SKEW_SECONDS = 60;

export const presentationSettingsNotInForm: SettingsNotInForm = (settings) =>
  present(settings, ['skewSeconds', 'readerAuth']).filter(
    (name) => name !== 'skewSeconds' || settings[name] !== DEFAULT_SKEW_SECONDS
  );

export const credentialSettingsNotInForm: SettingsNotInForm = (settings) => [
  ...present(settings, ['schemaMeta', 'subjectBinding']),
  // A new config is enabled, and so is one without the setting.
  ...(settings['disabled'] === true ? ["disabled (use Disable on the config's page)"] : []),
  ...(list(settings['config']?.credentialReusePolicy?.options).length > 1
    ? ['more than one option of credentialReusePolicy']
    : []),
];

export const issuanceSettingsNotInForm: SettingsNotInForm = (settings) =>
  present(settings, ['offerLifetimeSeconds', 'authenticSources']);

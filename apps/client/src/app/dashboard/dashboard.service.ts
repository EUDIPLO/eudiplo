import { Injectable } from '@angular/core';
import {
  credentialConfigControllerGetConfigs,
  presentationManagementControllerConfiguration,
  sessionControllerGetAllSessions,
  sessionControllerGetSessionStats,
  defaultAccessKeyChainControllerGet,
  type DefaultAccessKeyChainDto,
  keyChainControllerGetAll,
  keyChainControllerGetProvidersHealth,
  trustListControllerGetAllTrustLists,
  KeyChainResponseDto,
  ProviderHealthResponseDto,
  Session,
  SessionStatsResponseDto,
  SessionRetentionDto,
  SessionStatusCountsDto,
} from '@eudiplo/sdk-core';
import {
  type StoredIssuanceConfig,
  IssuanceConfigService,
} from '../issuance/issuance-config/issuance-config.service';
import { JwtService } from '../services/jwt.service';
import { SESSION_READER_ROLES } from '../session-management/session-roles';
import { KEY_ADMIN_ROLE, KEY_CHAIN_ROLES } from '../key-management/key-chain.service';
import { accessKeyChainsInUse } from '../key-management/default-access-key-chain';
import { apiErrorDetail, groupUnreachable } from '../utils/error-message';
import { lastDays, lastHours } from '../utils/local-day';
import {
  formatRegistrationCertExpiresIn,
  getIssuerRegistrationCertStatus,
  getRegistrationCertStatus,
  getRegistrationCertTimes,
  jwtTimes,
  type RegistrationCertStatus,
  registrationCertStatusSentence,
} from '../utils/registration-cert-status';

/**
 * Presentation registration certificate states that need a new certificate
 * soon or now. A purpose kept without JWT is left out: requests still work.
 */
const PRESENTATION_ATTENTION_STATUSES = new Set<RegistrationCertStatus>([
  'expiring',
  'expired',
  'invalid',
  'notYetValid',
]);

/** Issuer states that need attention; an enabled certificate without JWT is not served. */
const ISSUER_ATTENTION_STATUSES = new Set<RegistrationCertStatus>([
  ...PRESENTATION_ATTENTION_STATUSES,
  'missing',
]);

type AccessCertificateStatus = 'missing' | 'expired' | 'expiring' | 'healthy';

/** One backend request of the dashboard. */
export type DashboardSource =
  | 'keyChains'
  | 'credentials'
  | 'issuance'
  | 'presentations'
  | 'trustLists'
  | 'sessionStats'
  | 'recentSessions'
  | 'activity'
  | 'window'
  | 'kmsHealth';

const sourceLabels: Record<DashboardSource, string> = {
  keyChains: 'key chains',
  credentials: 'credential configs',
  issuance: 'issuer settings',
  presentations: 'verification configs',
  trustLists: 'trust lists',
  sessionStats: 'session counts',
  recentSessions: 'recent sessions',
  activity: 'session activity',
  window: 'session counts of the activity window',
  kmsHealth: 'KMS health',
};

const TOP_FAILURE_CODES = 5;
/** Requests that start from the result of the session counts request. */
const DERIVED_FROM_STATS = new Set<DashboardSource>(['activity', 'window']);
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/** Longest activity window the dashboard shows. */
const MAX_WINDOW_DAYS = 7;

/**
 * The time range of the activity chart and the window KPIs. Sessions deleted by
 * the retention cleanup no longer count, so the window never reaches further back
 * than the tenant keeps sessions.
 */
export interface ActivityWindow {
  unit: 'day' | 'hour';
  /** Bucket starts, oldest first; the last bucket is the current day or hour. */
  starts: Date[];
  /** For labels, for example "7 days" or "24 hours". */
  label: string;
  /** True when retention, not the dashboard's maximum, limits the window. */
  limitedByRetention: boolean;
}

/** Daily buckets for at least two days of kept sessions, hourly buckets otherwise. */
export function activityWindow(
  retention: Pick<SessionRetentionDto, 'ttlSeconds' | 'cleanupMode'>,
  now = new Date()
): ActivityWindow {
  const keepsAll = retention.cleanupMode === 'anonymize';
  const keptMs = retention.ttlSeconds * 1000;
  const days = keepsAll ? MAX_WINDOW_DAYS : Math.min(MAX_WINDOW_DAYS, Math.floor(keptMs / DAY_MS));
  if (days >= 2) {
    return {
      unit: 'day',
      starts: lastDays(days, now),
      label: `${days} days`,
      limitedByRetention: days < MAX_WINDOW_DAYS,
    };
  }
  const hours = Math.max(1, Math.min(24, Math.floor(keptMs / HOUR_MS)));
  return {
    unit: 'hour',
    starts: lastHours(hours, now),
    label: hours === 1 ? 'hour' : `${hours} hours`,
    limitedByRetention: true,
  };
}

/** Session counts of the sessions created in one bucket of the activity window. */
export interface BucketStats {
  start: Date;
  stats: SessionStatsResponseDto;
}

/** Outcome of the sessions created in one bucket; not completed covers expired, cancelled and open ones. */
export interface ActivityBucket {
  start: Date;
  total: number;
  completed: number;
  failed: number;
  notCompleted: number;
}

/**
 * The issuer settings source ended without a read: the dashboard could not find out whether
 * the tenant has any, and reading them with `issuance:manage` would store the default.
 */
class IssuerSettingsNotRead extends Error {
  constructor() {
    super('the issuer settings were not read');
    this.name = 'IssuerSettingsNotRead';
  }
}

export interface DashboardWarning {
  message: string;
  /**
   * Route to the page that fixes the cause, the tab `fragment` opens there, and
   * an accessible name when the label alone does not say which resource it opens.
   */
  action?: { label: string; route: string[]; fragment?: string; ariaLabel?: string };
  /** The cause is a failed request that loading again may fix. */
  retry?: boolean;
}

/** Network errors, timeouts, rate limits and server errors can pass on a retry. */
/** The key chain whose still valid certificate expires first, or undefined if none is valid. */
function nearestValidCertificate(
  keyChains: KeyChainResponseDto[],
  now: number
): { id: string; expiresAt: number } | undefined {
  let nearest: { id: string; expiresAt: number } | undefined;
  for (const keyChain of keyChains) {
    const notAfter = keyChain.activeCertificate?.notAfter;
    const expiresAt = notAfter ? Date.parse(notAfter) : Number.NaN;
    if (Number.isNaN(expiresAt) || expiresAt <= now) continue;
    if (!nearest || expiresAt < nearest.expiresAt) nearest = { id: keyChain.id, expiresAt };
  }
  return nearest;
}

function isRetryable(error: unknown): boolean {
  const status = (error as { statusCode?: unknown } | null | undefined)?.statusCode;
  return typeof status !== 'number' || status >= 500 || status === 408 || status === 429;
}

@Injectable({
  providedIn: 'root',
})
export class DashboardService {
  private readonly accessCertificateExpiringSoonDays = 30;
  private readonly loadedSources = new Set<DashboardSource>();
  /** Why each failed request failed. */
  private readonly failedSources = new Map<DashboardSource, unknown>();
  private loadId = 0;

  credentialConfigs = 0;
  presentationConfigs = 0;
  /** Only holds the session types the user may read. */
  sessionStats: Partial<SessionStatsResponseDto> = {};
  totalKeyChains = 0;
  accessKeyChains = 0;
  /** The access key chain whose certificate needs attention, or the one in use. */
  accessKeyChainId: string | null = null;
  hasActiveAccessCertificate = false;
  hasUsableAccessCertificate = false;
  accessCertificateStatus: AccessCertificateStatus = 'missing';
  /** True when the tenant names a default access key chain that no longer exists. */
  defaultAccessKeyChainMissing = false;
  accessCertificateExpiresAt: string | null = null;
  accessCertificateDaysUntilExpiry: number | null = null;
  trustListCount = 0;
  hasTrustList = false;
  hasIssuanceConfig = false;
  /**
   * Registration certificates that need attention: EUDIPLO does not renew them,
   * so the dashboard is the only early warning.
   */
  registrationCertificateWarnings: DashboardWarning[] = [];
  recentSessions: Session[] = [];
  /** The window of the activity chart and the window KPIs, once the retention is known. */
  activity: ActivityWindow | null = null;
  /** Session counts per bucket of the activity window, oldest first. */
  bucketStats: BucketStats[] = [];
  /**
   * Session counts of the whole window. The KPIs link to the session list from the
   * window's first day, since the list filters by day.
   */
  windowStats: Partial<SessionStatsResponseDto> = {};
  kmsProviders: ProviderHealthResponseDto[] = [];
  isLoading = true;
  /** When the last load finished. */
  lastUpdatedAt: Date | null = null;

  constructor(
    private readonly jwtService: JwtService,
    private readonly issuanceConfigService: IssuanceConfigService
  ) {}

  /**
   * The issuer settings as a source; no data for a tenant that has none stored. The dashboard
   * only works with them, so it reads them without storing the default
   * (`IssuanceConfigService.getStoredConfig`). When that could not tell whether the tenant has
   * any, with `issuance:manage`, the source fails with {@link IssuerSettingsNotRead} instead
   * of reading them.
   */
  private async storedIssuerSettings(): Promise<{ data: StoredIssuanceConfig['config'] }> {
    const { lookup, config } = await this.issuanceConfigService.getStoredConfig();
    if (lookup === 'would-store-default') throw new IssuerSettingsNotRead();
    return { data: config };
  }

  /** Whether the dashboard left the issuer settings unread, so it does not know of any. */
  private get issuerSettingsNotRead(): boolean {
    return this.failedSources.get('issuance') instanceof IssuerSettingsNotRead;
  }

  /**
   * Loads all dashboard data the user's roles allow. With `keepPrevious` the
   * previous values stay visible until the new ones arrive; a first load
   * starts empty, so no data of a previously signed-in user shows.
   */
  async getCounters({ keepPrevious = false } = {}): Promise<void> {
    const loadId = ++this.loadId;
    this.isLoading = true;
    if (!keepPrevious) {
      this.reset();
      this.lastUpdatedAt = null;
    }

    // Build list of promises based on user roles
    const promises: Promise<any>[] = [];
    const promiseKeys: DashboardSource[] = [];

    if (this.canReadKeyChains) {
      promises.push(
        Promise.all([
          keyChainControllerGetAll(),
          // Without it the card checks every access key chain, as for a tenant without default.
          defaultAccessKeyChainControllerGet().then(
            ({ data }) => data,
            () => undefined
          ),
        ]).then(([{ data }, defaultAccess]) => ({ data: { keyChains: data, defaultAccess } }))
      );
      promiseKeys.push('keyChains');
    }

    // Credential configs and issuer settings require issuance:read
    if (this.canReadIssuance) {
      promises.push(credentialConfigControllerGetConfigs());
      promiseKeys.push('credentials');
      promises.push(this.storedIssuerSettings());
      promiseKeys.push('issuance');
    }

    // Presentation configs require presentation:read
    if (this.canReadPresentationConfigs) {
      promises.push(presentationManagementControllerConfiguration());
      promiseKeys.push('presentations');
    }

    // Trust lists require presentation:manage
    if (this.canManagePresentation) {
      promises.push(trustListControllerGetAllTrustLists());
      promiseKeys.push('trustLists');
    }

    // Sessions require issuance:offer, presentation:request or sessions:read
    if (this.canViewSessions) {
      const allStats = sessionControllerGetSessionStats();
      promises.push(allStats);
      promiseKeys.push('sessionStats');
      promises.push(
        sessionControllerGetAllSessions({
          query: { pageSize: 5, sortBy: 'updatedAt', sortOrder: 'desc' },
        })
      );
      promiseKeys.push('recentSessions');
      // The window depends on the retention that comes with the counts.
      const window = allStats.then(({ data }) => activityWindow(data.retention));
      promises.push(
        window.then(async (activity) => ({
          data: { activity, buckets: await this.loadBucketStats(activity) },
        }))
      );
      promiseKeys.push('activity');
      // Carries the window too, so labels and links keep it when a bucket request fails.
      promises.push(
        window.then(async (activity) => {
          const { data } = await sessionControllerGetSessionStats({
            query: { createdFrom: activity.starts[0].toISOString() },
          });
          return { data: { activity, stats: data } };
        })
      );
      promiseKeys.push('window');
    }

    // KMS health requires the roles of key chains
    if (this.canReadKeyChains) {
      promises.push(keyChainControllerGetProvidersHealth());
      promiseKeys.push('kmsHealth');
    }

    const results = await Promise.allSettled(promises);
    // A newer load has started; its results win.
    if (loadId !== this.loadId) return;

    this.reset();
    results.forEach((result, index) => {
      const key = promiseKeys[index];
      if (result.status === 'fulfilled') {
        try {
          this.apply(key, result.value.data);
        } catch (error) {
          // The response does not have the expected shape; treat it like a failed request.
          console.error(`Unexpected ${sourceLabels[key]} response for the dashboard:`, error);
          this.failedSources.set(key, { message: 'the response has an unexpected format' });
          return;
        }
      } else {
        console.error(`Failed to load ${sourceLabels[key]} for the dashboard:`, result.reason);
        this.failedSources.set(key, result.reason);
        return;
      }
      this.loadedSources.add(key);
    });
    this.lastUpdatedAt = new Date();
    this.isLoading = false;
  }

  /** At least one load has finished. */
  get hasLoaded(): boolean {
    return this.lastUpdatedAt !== null;
  }

  isLoaded(source: DashboardSource): boolean {
    return this.loadedSources.has(source);
  }

  hasFailed(source: DashboardSource): boolean {
    return this.failedSources.has(source);
  }

  // Role-based visibility helpers
  /** Key chains and KMS providers can be read with issuance:read, presentation:read or keys:manage. */
  get canReadKeyChains(): boolean {
    return this.jwtService.hasRole(KEY_CHAIN_ROLES);
  }

  /** Creating key chains and configuring their certificates needs keys:manage. */
  get canManageKeyChains(): boolean {
    return this.jwtService.hasRole(KEY_ADMIN_ROLE);
  }

  /** Credential configs and issuer settings can be read with issuance:read. */
  get canReadIssuance(): boolean {
    return this.jwtService.hasRole('issuance:read');
  }

  /** Requesting a certificate from the EUDI Hub needs registrar:manage. */
  private get canRequestFromEudiHub(): boolean {
    return this.jwtService.hasRole('registrar:manage');
  }

  get canManageIssuance(): boolean {
    return this.jwtService.hasRole('issuance:manage');
  }

  get canManagePresentation(): boolean {
    return this.jwtService.hasRole('presentation:manage');
  }

  get isReadOnly(): boolean {
    return !this.canManageIssuance && !this.canManagePresentation;
  }

  get canOfferIssuance(): boolean {
    return this.jwtService.hasRole('issuance:offer');
  }

  get canViewSessions(): boolean {
    return this.jwtService.hasRole(SESSION_READER_ROLES);
  }

  get canReadPresentationConfigs(): boolean {
    return this.jwtService.hasRole('presentation:read');
  }

  get totalSessions(): number {
    return (this.sessionStats.issuance?.total ?? 0) + (this.sessionStats.presentation?.total ?? 0);
  }

  get sessionActive(): number {
    return this.countSessions('active');
  }

  get sessionFetched(): number {
    return this.countSessions('fetched');
  }

  get sessionCompleted(): number {
    return this.countSessions('completed');
  }

  get sessionExpired(): number {
    return this.countSessions('expired');
  }

  get sessionFailed(): number {
    return this.countSessions('failed');
  }

  get sessionCancelled(): number {
    return this.countSessions('cancelled');
  }

  get lastSuccessfulIssuanceAt(): string | null {
    return this.sessionStats.issuance?.lastCompletedAt ?? null;
  }

  get lastSuccessfulPresentationAt(): string | null {
    return this.sessionStats.presentation?.lastCompletedAt ?? null;
  }

  /** Sessions still waiting for the wallet, over all days; "pending" in the session list. */
  get pendingSessions(): number {
    return this.sessionActive + this.sessionFetched;
  }

  get activityBuckets(): ActivityBucket[] {
    return this.bucketStats.map(({ start, stats }) => {
      const types = [stats.issuance, stats.presentation].filter((type) => !!type);
      const sum = (read: (type: (typeof types)[number]) => number) =>
        types.reduce((total, type) => total + read(type), 0);
      const total = sum((type) => type.total);
      const completed = sum((type) => type.byStatus.completed);
      const failed = sum((type) => type.byStatus.failed);
      return { start, total, completed, failed, notCompleted: total - completed - failed };
    });
  }

  /** Sessions created in the current day or hour of the window. */
  get sessionsInCurrentBucket(): number {
    return this.activityBuckets.at(-1)?.total ?? 0;
  }

  private get windowTypes() {
    return [this.windowStats.issuance, this.windowStats.presentation].filter((type) => !!type);
  }

  private countInWindow(status: keyof SessionStatusCountsDto): number {
    return this.windowTypes.reduce((total, type) => total + type.byStatus[status], 0);
  }

  get sessionsInWindow(): number {
    return this.windowTypes.reduce((total, type) => total + type.total, 0);
  }

  get failedInWindow(): number {
    return this.countInWindow('failed');
  }

  /** Sessions of the window that reached completed, failed or expired. */
  get finishedInWindow(): number {
    return (
      this.countInWindow('completed') + this.countInWindow('failed') + this.countInWindow('expired')
    );
  }

  /** Completed share of the window's finished sessions, or null when none finished. */
  get successRate(): number | null {
    const finished = this.finishedInWindow;
    return finished === 0 ? null : this.countInWindow('completed') / finished;
  }

  /** The window's most frequent failure codes over both session types. */
  get topFailureCodes(): { code: string; count: number }[] {
    const counts = new Map<string, number>();
    for (const type of this.windowTypes) {
      for (const { code, count } of type.failureCodes) {
        counts.set(code, (counts.get(code) ?? 0) + count);
      }
    }
    return [...counts]
      .map(([code, count]) => ({ code, count }))
      .sort((left, right) => right.count - left.count || left.code.localeCompare(right.code))
      .slice(0, TOP_FAILURE_CODES);
  }

  get unhealthyKmsProviders(): ProviderHealthResponseDto[] {
    return this.kmsProviders.filter((provider) => !provider.ok);
  }

  /** At least one health signal of the operational health card applies to the user. */
  get hasHealthSignals(): boolean {
    return (
      this.canReadKeyChains ||
      this.canManagePresentation ||
      !!this.sessionStats.issuance ||
      !!this.sessionStats.presentation
    );
  }

  // Prerequisites check - only relevant if user can manage key chains
  get hasPrerequisites(): boolean {
    return this.prerequisiteReason === null;
  }

  // Issuance readiness
  get isReadyToIssue(): boolean {
    if (!this.canOfferIssuance) {
      return false; // User can't create offers
    }
    return this.issueReadinessReason === null;
  }

  // Verification readiness
  get isReadyToVerify(): boolean {
    if (!this.canReadPresentationConfigs) {
      return false; // User can't see verification configs
    }
    return this.verifyReadinessReason === null;
  }

  // Overall setup complete (at least one path is ready)
  // Offer-only or request-only access is not a setup the user completed
  private get isIssuanceSetUp(): boolean {
    return this.canManageIssuance && this.isReadyToIssue;
  }

  private get isVerificationSetUp(): boolean {
    return this.canManagePresentation && this.isReadyToVerify;
  }

  get isSetupComplete(): boolean {
    return this.isIssuanceSetUp || this.isVerificationSetUp;
  }

  // Show setup guide if prerequisites are not met OR neither path is ready
  get showSetupGuide(): boolean {
    // A failed request would show steps as missing; the warning offers a retry instead.
    if (this.isReadOnly || this.setupSources.some((source) => this.hasFailed(source))) {
      return false;
    }

    return !this.hasPrerequisites || (!this.isIssuanceSetUp && !this.isVerificationSetUp);
  }

  get issueReadinessReason(): string | null {
    if (!this.canOfferIssuance) {
      return 'Read-only: missing issuance:offer role';
    }
    const prerequisite = this.prerequisiteReason;
    if (prerequisite) {
      return prerequisite;
    }
    // Settings the dashboard left unread do not keep the offer form, which reads them, closed.
    if (this.hasFailed('issuance') && !this.issuerSettingsNotRead) {
      return 'Issuer settings could not be loaded';
    }
    if (this.hasFailed('credentials')) {
      return 'Credential configs could not be loaded';
    }
    if (!this.hasIssuanceConfig && !this.issuerSettingsNotRead) {
      return this.canManageIssuance
        ? 'No issuer settings'
        : 'No issuer settings; ask a user with issuance:manage to configure them';
    }
    if (this.credentialConfigs === 0) {
      return this.canManageIssuance
        ? 'No credential config'
        : 'No credential config; ask a user with issuance:manage to create one';
    }
    return null;
  }

  get verifyReadinessReason(): string | null {
    if (!this.canReadPresentationConfigs) {
      return 'Read-only: missing presentation:read role';
    }
    const prerequisite = this.prerequisiteReason;
    if (prerequisite) {
      return prerequisite;
    }
    if (this.hasFailed('presentations')) {
      return 'Verification configs could not be loaded';
    }
    if (this.presentationConfigs === 0) {
      return this.canManagePresentation
        ? 'No verification config'
        : 'No verification config; ask a user with presentation:manage to create one';
    }
    return null;
  }

  // Key chains are only loaded for users who can read them; not relevant otherwise.
  private get prerequisiteReason(): string | null {
    if (!this.canReadKeyChains) {
      return null;
    }
    if (this.hasFailed('keyChains')) {
      return 'Key chains could not be loaded';
    }
    // Only keys:manage creates key chains; other callers learn whom to ask.
    const ask = this.canManageKeyChains ? '' : '; creating one needs the keys:manage role';
    if (this.totalKeyChains === 0) {
      return `No key chain configured${ask}`;
    }
    if (this.accessKeyChains === 0) {
      return `No access key chain configured${ask}`;
    }
    if (this.defaultAccessKeyChainMissing) {
      return 'The default access key chain no longer exists';
    }
    if (!this.hasActiveAccessCertificate) {
      return 'No access certificate configured';
    }
    if (!this.hasUsableAccessCertificate) {
      return 'Access certificate is expired';
    }
    return null;
  }

  /** The requests the setup guide relies on. */
  private get setupSources(): DashboardSource[] {
    const sources: DashboardSource[] = [];
    if (this.canReadKeyChains) sources.push('keyChains');
    if (this.canManageIssuance) sources.push('credentials', 'issuance');
    if (this.canManagePresentation) sources.push('presentations');
    return sources;
  }

  /**
   * Where to fix the access certificate: the affected key chain, which readers can open and
   * registrar:manage can request a certificate on, the key list for a default that no longer
   * exists, or a new key chain. Null when a key chain would have to be created and the caller
   * lacks keys:manage.
   */
  get accessCertificateRoute(): string[] | null {
    if (this.accessKeyChainId) return ['/keys', this.accessKeyChainId];
    if (this.defaultAccessKeyChainMissing) return ['/keys'];
    return this.canManageKeyChains ? ['/keys/create'] : null;
  }

  /** The label of the link to `accessCertificateRoute`. */
  get accessCertificateLinkLabel(): string {
    if (this.canManageKeyChains) return 'Configure';
    return this.accessKeyChainId ? 'View key chain' : 'View keys';
  }

  get accessCertificateStatusLabel(): string {
    switch (this.accessCertificateStatus) {
      case 'healthy':
        return 'Healthy';
      case 'expiring':
        return 'Expiring soon';
      case 'expired':
        return 'Expired';
      default:
        return 'Missing';
    }
  }

  get warnings(): DashboardWarning[] {
    const warnings: DashboardWarning[] = [];
    const failures = [...this.failedSources]
      // Activity and window build on the session counts; their failure is the same one.
      .filter(([source]) => !(DERIVED_FROM_STATS.has(source) && this.hasFailed('sessionStats')))
      // Not a failed request; it has its own warning below.
      .filter(([, error]) => !(error instanceof IssuerSettingsNotRead))
      .map(([source, error]) => ({ label: sourceLabels[source], error }));
    // One warning for all requests the backend did not answer, so the hint appears once. It comes
    // first: an unreachable backend is the likeliest cause of the other failures too.
    const { unreachable, other } = groupUnreachable(
      failures,
      (labels) => `Could not load ${labels}`
    );
    if (unreachable) {
      warnings.push({ message: unreachable, retry: true });
    }
    for (const { label, error } of other) {
      const detail = apiErrorDetail(error);
      warnings.push({
        message: detail ? `Could not load ${label}: ${detail}` : `Could not load ${label}.`,
        retry: isRetryable(error),
      });
    }

    if (this.issuerSettingsNotRead) {
      // Loading again rarely helps: the usual cause is a proxy that does not pass the path on.
      warnings.push({
        message:
          'Issuer settings were not read: the issuer metadata of the tenant (/.well-known/openid-credential-issuer) did not tell whether it has any, and reading them with issuance:manage would create default ones for a tenant without. Open Issuer Settings to see them.',
        action: { label: 'Open Issuer Settings', route: ['/issuance-config'] },
      });
    }

    const certificateWarning = this.accessCertificateWarning;
    if (certificateWarning) {
      warnings.push(certificateWarning);
    }
    warnings.push(...this.registrationCertificateWarnings);

    for (const provider of this.unhealthyKmsProviders) {
      const reason = provider.error ? `: ${provider.error}` : '.';
      warnings.push({
        message: `KMS provider ${provider.providerId} is not reachable${reason}`,
        action: { label: 'Open KMS Providers', route: ['/kms'] },
      });
    }

    if (this.canManagePresentation && this.isLoaded('trustLists') && !this.hasTrustList) {
      warnings.push({
        message: 'No trust list configured. Presentation trust-chain validation may fail.',
        action: { label: 'Add Trust List', route: ['/trust-list/create'] },
      });
    }

    return warnings;
  }

  // A missing or expired certificate blocks the setup, so the setup guide shows it with a link.
  private get accessCertificateWarning(): DashboardWarning | null {
    // Key chains are only loaded for users who can read them.
    if (!this.canReadKeyChains || !this.isLoaded('keyChains')) {
      return null;
    }
    if (this.accessCertificateStatus === 'expiring') {
      return {
        message: `Access certificate expires within ${this.accessCertificateExpiringSoonDays} days. Plan renewal to avoid interruptions.`,
        action: { label: 'Open Access Key Chain', route: this.accessCertificateRoute ?? ['/keys'] },
      };
    }
    return null;
  }

  get hasWarnings(): boolean {
    return this.warnings.length > 0;
  }

  private reset(): void {
    this.loadedSources.clear();
    this.failedSources.clear();
    this.sessionStats = {};
    this.totalKeyChains = 0;
    this.accessKeyChains = 0;
    this.accessKeyChainId = null;
    this.hasActiveAccessCertificate = false;
    this.hasUsableAccessCertificate = false;
    this.accessCertificateStatus = 'missing';
    this.defaultAccessKeyChainMissing = false;
    this.accessCertificateExpiresAt = null;
    this.accessCertificateDaysUntilExpiry = null;
    this.trustListCount = 0;
    this.hasTrustList = false;
    this.credentialConfigs = 0;
    this.presentationConfigs = 0;
    this.hasIssuanceConfig = false;
    this.registrationCertificateWarnings = [];
    this.recentSessions = [];
    this.activity = null;
    this.bucketStats = [];
    this.windowStats = {};
    this.kmsProviders = [];
  }

  /** One stats request per bucket, so day boundaries follow the browser's time zone. */
  private loadBucketStats(activity: ActivityWindow): Promise<BucketStats[]> {
    return Promise.all(
      activity.starts.map(async (start) => {
        const next = new Date(start);
        if (activity.unit === 'day') next.setDate(next.getDate() + 1);
        else next.setHours(next.getHours() + 1);
        const { data } = await sessionControllerGetSessionStats({
          query: {
            createdFrom: start.toISOString(),
            createdTo: new Date(next.getTime() - 1).toISOString(),
          },
        });
        return { start, stats: data };
      })
    );
  }

  private apply(source: DashboardSource, data: any): void {
    switch (source) {
      case 'credentials':
        this.credentialConfigs = data.length;
        break;
      case 'presentations':
        this.presentationConfigs = data.length;
        // Only those who can change a configuration can request its certificate.
        if (this.canManagePresentation) {
          this.registrationCertificateWarnings.push(
            ...presentationRegistrationCertificateWarnings(data, this.canRequestFromEudiHub)
          );
        }
        break;
      case 'sessionStats':
        this.sessionStats = data;
        break;
      case 'recentSessions':
        this.recentSessions = data.items;
        break;
      case 'activity':
        this.activity = data.activity;
        this.bucketStats = data.buckets;
        break;
      case 'window':
        this.activity = data.activity;
        this.windowStats = data.stats;
        break;
      case 'kmsHealth':
        this.kmsProviders = data;
        break;
      case 'keyChains':
        // EUDIPLO creates the encryption and authorization server key chains itself; they sign no
        // credentials or presentations, so they do not complete the "create a key chain" step.
        this.totalKeyChains = data.keyChains.filter(
          (kc: KeyChainResponseDto) =>
            kc.usageType !== 'encrypt' && kc.usageType !== 'authorizationServer'
        ).length;
        this.applyAccessCertificateHealth(
          data.keyChains.filter((kc: KeyChainResponseDto) => kc.usageType === 'access'),
          data.defaultAccess
        );
        break;
      case 'issuance': {
        this.hasIssuanceConfig = !!data;
        const warning = issuerRegistrationCertificateWarning(
          data?.registrationCertificate,
          this.canRequestFromEudiHub
        );
        if (warning) this.registrationCertificateWarnings.push(warning);
        break;
      }
      case 'trustLists':
        this.trustListCount = data.length;
        this.hasTrustList = this.trustListCount > 0;
        break;
    }
  }

  /**
   * With a default access key chain set for the tenant, requests without their own access key
   * chain use only that one, so only its certificate counts.
   */
  private applyAccessCertificateHealth(
    accessKeyChains: KeyChainResponseDto[],
    defaultAccess?: DefaultAccessKeyChainDto
  ): void {
    this.accessKeyChains = accessKeyChains.length;
    const { keyChains: used, defaultMissing } = accessKeyChainsInUse(
      accessKeyChains,
      defaultAccess
    );
    this.defaultAccessKeyChainMissing = defaultMissing;
    this.accessKeyChainId = used[0]?.id ?? null;

    const now = Date.now();
    const withCertificate = used.filter((kc) => !!kc.activeCertificate?.pem);

    this.hasActiveAccessCertificate = withCertificate.length > 0;

    if (withCertificate.length === 0) {
      this.hasUsableAccessCertificate = false;
      this.accessCertificateStatus = 'missing';
      this.accessCertificateExpiresAt = null;
      this.accessCertificateDaysUntilExpiry = null;
      return;
    }

    const nearest = nearestValidCertificate(withCertificate, now);
    this.hasUsableAccessCertificate = nearest !== undefined;

    if (!nearest) {
      this.accessKeyChainId = withCertificate[0].id;
      this.accessCertificateStatus = 'expired';
      this.accessCertificateExpiresAt = null;
      this.accessCertificateDaysUntilExpiry = null;
      return;
    }

    this.accessKeyChainId = nearest.id;
    this.accessCertificateExpiresAt = new Date(nearest.expiresAt).toISOString();
    this.accessCertificateDaysUntilExpiry = Math.max(
      0,
      Math.ceil((nearest.expiresAt - now) / (24 * 60 * 60 * 1000))
    );

    if (nearest.expiresAt - now <= this.accessCertificateExpiringSoonDays * 24 * 60 * 60 * 1000) {
      this.accessCertificateStatus = 'expiring';
      return;
    }

    this.accessCertificateStatus = 'healthy';
  }

  private countSessions(status: keyof SessionStatusCountsDto): number {
    return (
      (this.sessionStats.issuance?.byStatus[status] ?? 0) +
      (this.sessionStats.presentation?.byStatus[status] ?? 0)
    );
  }
}

/** A warning for each presentation configuration whose registration certificate needs attention. */
function presentationRegistrationCertificateWarnings(
  configs: { id: string; description?: string | null; registration_cert?: unknown }[],
  canRequestFromEudiHub: boolean
): DashboardWarning[] {
  return configs.flatMap((config) => {
    const status = getRegistrationCertStatus(config as never);
    if (!PRESENTATION_ATTENTION_STATUSES.has(status)) return [];
    const sentence = registrationCertStatusSentence(
      status,
      formatRegistrationCertExpiresIn(getRegistrationCertTimes(config as never)),
      { canRequestFromEudiHub }
    );
    // The ID makes the name unique; the description alone may repeat.
    const description = config.description?.trim();
    const name = description ? `"${description}" (${config.id})` : config.id;
    return [
      {
        message: `Registration certificate of verification config ${name}: ${sentence}.`,
        action: {
          label: 'Open Security Tab',
          route: ['/presentation-config', config.id],
          fragment: 'security',
          ariaLabel: `Open the Security tab of verification config ${name}`,
        },
      },
    ];
  });
}

/** A warning when the issuer registration certificate needs attention. */
function issuerRegistrationCertificateWarning(
  settings: { enabled?: boolean; jwt?: string } | null | undefined,
  canRequestFromEudiHub: boolean
): DashboardWarning | null {
  const status = getIssuerRegistrationCertStatus(settings);
  if (!ISSUER_ATTENTION_STATUSES.has(status)) return null;
  const sentence = registrationCertStatusSentence(
    status,
    formatRegistrationCertExpiresIn(settings?.jwt ? jwtTimes(settings.jwt) : undefined),
    { canRequestFromEudiHub }
  );
  return {
    message: `Issuer registration certificate: ${sentence}.`,
    action: {
      label: 'Open Registration Certificate',
      route: ['/issuance-config'],
      fragment: 'registration-certificate',
    },
  };
}

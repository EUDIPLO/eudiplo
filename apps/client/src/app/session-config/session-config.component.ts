import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  Injector,
  OnInit,
  ViewChild,
} from '@angular/core';
import { FormBuilder, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { SessionConfigService, SessionCleanupMode, cleanupModes } from './session-config.service';
import {
  type SessionRetentionDto,
  SessionStorageConfig,
  UpdateSessionConfigDto,
} from '@eudiplo/sdk-core';
import {
  type RetentionSetting,
  ROLE_LIMIT_NOTICE,
  retentionRefusal,
  settingNames,
  settingsShortenedBy,
  shortenedSettingsOf,
} from './retention-shortened';
import { ConfigOwnershipDirective } from '../config-portability/config-ownership.directive';
import { ConfigOwnershipNoticeComponent } from '../config-portability/config-ownership-notice.component';
import { ConfigOwnershipService } from '../config-portability/config-ownership.service';
import { RestrictionNoticeComponent } from '../common/restriction-notice.component';
import { joinList } from '../utils/join-list';
import { focusAfterRenderIfLost } from '../common/focus-if-lost.util';
import { LoadErrorComponent } from '../common/load-error.component';
import { showFieldsToFix } from '../common/field-to-fix.util';
import { resetDefaultsTooltip, WAIT_FOR_CHANGE } from '../common/reset-defaults';
import { DELETED_SESSION_CREDENTIALS } from '../session-management/session-delete-question';
import { getApiErrorMessage } from '../utils/error-message';
import { openErrorSnackBar } from '../utils/error-snackbar';
import { wholeNumberValidator } from '../utils/whole-number-validator';
import type { PageWithUnsavedChanges } from '../services/unsaved-changes.service';
import { ReadOnlyNoticeComponent } from '../common/read-only-notice.component';
import { RoleLockDirective } from '../common/role-lock.directive';
import { SHARED_WRITE_ROLES } from '../services/resource-roles';
import { JwtService } from '../services/jwt.service';
import { DocsLinkComponent } from '../docs/docs-link.component';

/** Longest period the backend accepts: 100 years in seconds. */
const MAX_RETENTION_SECONDS = 3153600000;

/** The retention fields that `null` resets to the instance default. */
const RETENTION_FIELDS = [
  'evidenceRetentionSeconds',
  'logRetentionSeconds',
  'keepIssuanceRecords',
] as const;
type RetentionField = (typeof RETENTION_FIELDS)[number];

/** The fields that hold a period in seconds. */
type PeriodField = 'ttlSeconds' | 'evidenceRetentionSeconds' | 'logRetentionSeconds';

@Component({
  selector: 'app-session-config',
  imports: [
    ReactiveFormsModule,
    MatCardModule,
    MatFormFieldModule,
    MatInputModule,
    MatButtonModule,
    MatSelectModule,
    MatIconModule,
    MatTooltipModule,
    MatSnackBarModule,
    MatProgressSpinnerModule,
    ConfigOwnershipDirective,
    RoleLockDirective,
    ReadOnlyNoticeComponent,
    ConfigOwnershipNoticeComponent,
    RestrictionNoticeComponent,
    LoadErrorComponent,
    DocsLinkComponent,
  ],
  templateUrl: './session-config.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './session-config.component.scss',
})
export class SessionConfigComponent implements OnInit, PageWithUnsavedChanges {
  /** Creating, changing and deleting it needs issuance:manage or presentation:manage; reading needs less. */
  readonly writeRoles = SHARED_WRITE_ROLES;
  private readonly jwtService = inject(JwtService);
  private readonly ownership = inject(ConfigOwnershipService);
  readonly roleLimitNotice = ROLE_LIMIT_NOTICE;
  /** A configuration bundle manages the tenant's settings: nothing is changed here. */
  private fileManaged = false;

  /** A caller without the write role reads the form, disabled, with a notice why. */
  get readOnly(): boolean {
    return !this.jwtService.hasRole(this.writeRoles);
  }

  configForm: FormGroup;
  isLoading = true;
  isSaving = false;
  /** Set when the stored settings could not be loaded; the form stays hidden. */
  loadError = '';
  currentConfig: SessionStorageConfig | null = null;
  /**
   * The settings in effect, the tenant's values or else the global defaults, for a caller who
   * may not remove data sooner than they do. Undefined for other callers, and when they could
   * not be loaded: the backend then still refuses such a change.
   */
  inEffect?: SessionRetentionDto;
  /**
   * The settings whose global default removes data sooner than `config`, as the backend said
   * when it refused to reset it. The defaults are not known before.
   */
  private resetRefusal?: { config: SessionStorageConfig | null; settings: RetentionSetting[] };

  /**
   * Where focus goes when a retry removes the error card with its focused
   * Retry button, or a reset ends while focus is nowhere.
   */
  @ViewChild('settingsTitle', { read: ElementRef })
  private readonly settingsTitle?: ElementRef<HTMLElement>;
  /** Takes the focus back after a save that ended with focus nowhere; Safari does not focus a clicked button. */
  @ViewChild('saveButton', { read: ElementRef })
  private readonly saveButton?: ElementRef<HTMLButtonElement>;
  private readonly injector = inject(Injector);
  /** Holds the fields; Save focuses the first invalid one. */
  @ViewChild('formElement', { read: ElementRef })
  private readonly formElement?: ElementRef<HTMLFormElement>;

  cleanupModes = cleanupModes;

  /** Shown in the Full Delete warning: what deleting a session means for its credentials. */
  readonly deletedSessionCredentials = DELETED_SESSION_CREDENTIALS;

  /** Common TTLs; null clears the TTL, so the global default applies. */
  readonly ttlPresets: { label: string; seconds: number | null }[] = [
    { label: '1 hour', seconds: 3600 },
    { label: '24 hours', seconds: 86400 },
    { label: '7 days', seconds: 604800 },
    { label: '30 days', seconds: 2592000 },
    { label: 'Use default', seconds: null },
  ];

  constructor(
    private readonly fb: FormBuilder,
    private readonly sessionConfigService: SessionConfigService,
    private readonly snackBar: MatSnackBar
  ) {
    this.configForm = this.fb.group({
      ttlSeconds: [
        null as number | null,
        [Validators.min(60), Validators.max(MAX_RETENTION_SECONDS), wholeNumberValidator],
      ],
      // null follows the instance's SESSION_CLEANUP_MODE.
      cleanupMode: [null as SessionCleanupMode | null],
      // Empty fields follow SESSION_EVIDENCE_RETENTION, SESSION_LOG_RETENTION
      // and SESSION_KEEP_ISSUANCE_RECORDS.
      evidenceRetentionSeconds: [
        null as number | null,
        [Validators.min(60), Validators.max(MAX_RETENTION_SECONDS), wholeNumberValidator],
      ],
      logRetentionSeconds: [
        null as number | null,
        [Validators.min(60), Validators.max(MAX_RETENTION_SECONDS), wholeNumberValidator],
      ],
      keepIssuanceRecords: [null as boolean | null],
    });
  }

  /** Whether issuance records are kept is the tenant administrator's decision. */
  readonly canChangeIssuanceRecords = this.jwtService.hasRole(['tenant:admin']);

  /**
   * The settings apply to the sessions of both sides, so a caller who changes them without
   * tenant:admin may keep data longer but not remove it sooner.
   */
  get needsAdminToShorten(): boolean {
    return !this.readOnly && !this.canChangeIssuanceRecords && !this.fileManaged;
  }

  ngOnInit() {
    // Disabled controls keep their values, so nothing counts as an unsaved change.
    if (this.readOnly) this.configForm.disable();
    else if (!this.canChangeIssuanceRecords) this.configForm.get('keepIssuanceRecords')?.disable();
    void this.loadConfig();
  }

  async loadConfig(): Promise<void> {
    const retrying = this.loadError !== '';
    this.isLoading = true;
    this.loadError = '';
    try {
      const [config] = await Promise.all([
        this.sessionConfigService.getConfig(),
        // Both only say what a caller without tenant:admin may not do; nobody else waits.
        this.loadOwnership().then(() => this.loadInEffect()),
      ]);
      this.currentConfig = config;
    } catch (error) {
      console.error('Load error:', error);
      this.loadError = getApiErrorMessage(error, 'Failed to load the session settings');
      return;
    } finally {
      this.isLoading = false;
    }
    this.patchForm(this.currentConfig);
    if (retrying && !this.loadError) {
      focusAfterRenderIfLost(this.injector, () => this.settingsTitle?.nativeElement);
    }
  }

  /**
   * Whether a configuration bundle manages the settings; the ownership notice and the locked
   * buttons share this request. Unknown counts as not managed.
   */
  private async loadOwnership(): Promise<void> {
    if (this.readOnly || this.canChangeIssuanceRecords) return;
    try {
      const tenant = await this.ownership.get('Tenant', 'tenant');
      this.fileManaged = tenant?.ownership === 'file-managed';
    } catch {
      this.fileManaged = false;
    }
  }

  /**
   * Loads the settings in effect for a caller who may not shorten them. A failure leaves them
   * unknown: the page then names no value, and the backend still refuses a shorter one.
   */
  private async loadInEffect(): Promise<void> {
    if (!this.needsAdminToShorten) return;
    try {
      this.inEffect = await this.sessionConfigService.getRetentionInEffect();
    } catch (error) {
      console.warn('Could not load the session settings in effect:', error);
      this.inEffect = undefined;
    }
  }

  /**
   * The update endpoint keeps a stored cleanup mode when the field is omitted
   * and has no value to clear it, so "Use global default" is only offered while
   * no mode is stored. Reset to Defaults clears a stored mode (and the TTL).
   */
  get hasStoredCleanupMode(): boolean {
    return !!this.currentConfig?.cleanupMode;
  }

  /** Whether the tenant overrides any global default, so Reset has something to do. */
  get hasStoredOverride(): boolean {
    return (
      this.hasStoredCleanupMode ||
      !!this.currentConfig?.ttlSeconds ||
      RETENTION_FIELDS.some((field) => this.currentConfig?.[field] != null)
    );
  }

  /** Whether the TTL field holds this preset; an empty field matches "Use default". */
  isTtlPreset(seconds: number | null): boolean {
    return this.formTtl() === seconds;
  }

  /** Whether the form differs from the stored settings, including changes made by a preset. */
  get hasChanges(): boolean {
    const cleanupMode = (this.configForm.get('cleanupMode')?.value ?? null) as string | null;
    return (
      this.formTtl() !== (this.currentConfig?.ttlSeconds ?? null) ||
      cleanupMode !== (this.currentConfig?.cleanupMode ?? null) ||
      RETENTION_FIELDS.some(
        (field) => this.formValue(field) !== (this.currentConfig?.[field] ?? null)
      )
    );
  }

  /** A retention field of the form, null while it is empty. */
  private formValue(field: RetentionField): number | boolean | null {
    const value = this.configForm.get(field)?.value as number | boolean | '' | null | undefined;
    return value === '' || value == null ? null : value;
  }

  hasUnsavedChanges(): boolean {
    return this.hasChanges;
  }

  /** The TTL field as a number, null while it is empty. */
  private formTtl(): number | null {
    const value = this.configForm.get('ttlSeconds')?.value as number | '' | null | undefined;
    return value === '' || value == null ? null : value;
  }

  /** Reset also removes a stored issuance record setting, which only tenant:admin may change. */
  get resetNeedsTenantAdmin(): boolean {
    return this.currentConfig?.keepIssuanceRecords != null && !this.canChangeIssuanceRecords;
  }

  /**
   * The settings whose global default removes data sooner than the stored settings, once the
   * backend refused to reset them for that; empty before, and after the stored settings changed.
   */
  private get resetRefusedSettings(): RetentionSetting[] {
    return this.resetRefusal?.config === this.currentConfig ? this.resetRefusal.settings : [];
  }

  /** Whether the backend refuses a reset by this caller: Reset then says why instead of asking. */
  get resetBlocked(): boolean {
    return this.resetNeedsTenantAdmin || this.resetRefusedSettings.length > 0;
  }

  /**
   * Whether a reset by this caller may be refused: a global default, which is not known here,
   * replaces a stored period or Anonymize and may remove data sooner.
   */
  get resetMayNeedTenantAdmin(): boolean {
    const stored = this.currentConfig;
    return (
      this.needsAdminToShorten &&
      (!!stored?.ttlSeconds ||
        stored?.evidenceRetentionSeconds != null ||
        stored?.logRetentionSeconds != null ||
        stored?.cleanupMode === 'anonymize')
    );
  }

  get resetTooltip(): string {
    if (!this.isSaving && this.hasStoredOverride) {
      if (this.resetNeedsTenantAdmin) {
        return 'Only a tenant administrator (tenant:admin) can reset while an issuance record setting is stored';
      }
      if (this.resetRefusedSettings.length) {
        return `Only a tenant administrator (tenant:admin) can reset: the global default of ${settingNames(this.resetRefusedSettings)} removes data sooner than the stored settings`;
      }
      if (this.resetMayNeedTenantAdmin) {
        return 'Reset to global defaults. Refused without tenant:admin if a default removes data sooner than the stored settings';
      }
    }
    return resetDefaultsTooltip(this.isSaving, this.hasStoredOverride);
  }

  /**
   * Full Delete would delete sessions that are only anonymized now, which a caller without
   * tenant:admin may not choose.
   */
  get fullDeleteNeedsAdmin(): boolean {
    return this.needsAdminToShorten && this.inEffect?.cleanupMode === 'anonymize';
  }

  /** What the select says about a mode: why the caller cannot choose it, else what it does. */
  cleanupModeDescription(mode: (typeof cleanupModes)[number]): string {
    return mode.value === 'full' && this.fullDeleteNeedsAdmin
      ? 'Needs the tenant:admin role: sessions are anonymized now, and Full Delete removes them'
      : mode.description;
  }

  /**
   * Said under a period field while saving its value needs tenant:admin: it is shorter than the
   * period in effect, or the field was emptied and the global default, which is not known here,
   * may be shorter than the stored value. '' otherwise, and for a caller who may shorten it.
   */
  needsAdminHint(field: PeriodField): string {
    if (!this.needsAdminToShorten) return '';
    const value = this.periodValue(field);
    if (value === null) {
      const stored = this.currentConfig?.[field];
      return stored
        ? `Emptied, the global default applies: if it is shorter than the stored ${this.formatTtl(stored)}, saving needs the tenant:admin role.`
        : '';
    }
    // The rule that refuses the save decides the hint as well.
    if (!this.inEffect || !settingsShortenedBy({ [field]: value }, this.inEffect).length) return '';
    const current = this.inEffect[field];
    return current === null
      ? 'Logs are now kept until their session is deleted, so saving a period needs the tenant:admin role.'
      : `Shorter than the ${this.formatTtl(current)} in effect, so saving it needs the tenant:admin role.`;
  }

  /**
   * What the warning under the cleanup mode says while the tenant stores none: the mode in
   * effect when the page knows it, else that the global default may delete.
   */
  get defaultCleanupWarning(): 'full' | 'anonymize' | 'unknown' {
    return this.inEffect?.cleanupMode ?? 'unknown';
  }

  /**
   * ": 1 day" after "Global default (…)" in the summary, for a setting the tenant does not store
   * while the page knows the value in effect; '' otherwise. A caller who may not go below that
   * value sees it before typing one.
   */
  defaultInEffect(setting: RetentionSetting): string {
    if (!this.inEffect || this.currentConfig?.[setting]) return '';
    if (setting === 'cleanupMode') return `: ${this.cleanupModeLabel(this.inEffect.cleanupMode)}`;
    const seconds = this.inEffect[setting];
    return seconds === null ? '' : `: ${this.formatTtl(seconds)}`;
  }

  /**
   * The settings by which `update` removes data sooner than the settings in effect, for a caller
   * the backend refuses that to; empty when the settings in effect are not known.
   */
  private shortenedWithoutAdmin(update: UpdateSessionConfigDto): RetentionSetting[] {
    return this.needsAdminToShorten && this.inEffect
      ? settingsShortenedBy(update, this.inEffect)
      : [];
  }

  /** A period field of the form as a number, null while it is empty. */
  private periodValue(field: PeriodField): number | null {
    return field === 'ttlSeconds' ? this.formTtl() : (this.formValue(field) as number | null);
  }

  /** Save stays focusable while another change runs, so its tooltip says why it waits. */
  get saveTooltip(): string {
    return this.isSaving ? WAIT_FOR_CHANGE : '';
  }

  async onSave(): Promise<void> {
    // `disabledInteractive` keeps the button clickable while it looks disabled.
    if (this.isSaving || this.loadError) return;
    // The form is disabled for readers, and Save is locked; this only guards a stray submit.
    if (this.readOnly) return;
    if (this.configForm.invalid) {
      showFieldsToFix(this.configForm, {
        snackBar: this.snackBar,
        injector: this.injector,
        container: () => this.formElement?.nativeElement,
        sections: [
          { name: 'Session Time-to-Live (TTL)', controls: [this.configForm.get('ttlSeconds')] },
          { name: 'Cleanup Mode', controls: [this.configForm.get('cleanupMode')] },
          {
            name: 'Evidence, Logs and Issuance Records',
            controls: [
              this.configForm.get('evidenceRetentionSeconds'),
              this.configForm.get('logRetentionSeconds'),
            ],
          },
        ],
      });
      return;
    }

    const update = this.buildUpdate();
    // What the backend refuses for this caller is said at once, without the question below.
    let shortened = this.shortenedWithoutAdmin(update);
    if (shortened.length) {
      // Someone else may have changed the settings since this page loaded them: judge by the
      // current ones. When they cannot be loaded, the backend decides.
      // Save is busy meanwhile, so a second Enter or Reset does not start beside this one.
      this.isSaving = true;
      try {
        await this.loadInEffect();
      } finally {
        this.isSaving = false;
      }
      shortened = this.shortenedWithoutAdmin(update);
    }
    if (shortened.length) {
      openErrorSnackBar(this.snackBar, retentionRefusal('save', shortened));
      this.formElement?.nativeElement
        .querySelector<HTMLElement>(`[formcontrolname="${shortened[0]}"]`)
        ?.focus();
      return;
    }
    const question = this.saveConfirmation(update);
    if (question && !confirm(question)) {
      // The dialog can end with focus nowhere, as a save does.
      focusAfterRenderIfLost(this.injector, () => this.saveButton?.nativeElement);
      return;
    }
    this.isSaving = true;
    try {
      this.currentConfig = await this.sessionConfigService.updateConfig(update);
      // The hints compare with the settings in effect, which the save changed.
      void this.loadInEffect();
    } catch (error) {
      const refused = shortenedSettingsOf(error);
      openErrorSnackBar(
        this.snackBar,
        refused.length
          ? retentionRefusal('save', refused)
          : getApiErrorMessage(error, 'Failed to save configuration')
      );
      return;
    } finally {
      this.isSaving = false;
      focusAfterRenderIfLost(this.injector, () => this.saveButton?.nativeElement);
    }
    this.patchForm(this.currentConfig);
    this.snackBar.open('Session configuration saved successfully', 'Close', {
      duration: 3000,
    });
  }

  async onReset(): Promise<void> {
    // `disabledInteractive` keeps the button clickable while it looks disabled.
    if (
      this.isSaving ||
      !this.hasStoredOverride ||
      this.resetBlocked ||
      !confirm(this.resetConfirmation())
    ) {
      return;
    }

    this.isSaving = true;
    try {
      await this.sessionConfigService.resetConfig();
    } catch (error) {
      // A global default removes data sooner: Reset says so from now on instead of asking again.
      const refused = shortenedSettingsOf(error);
      if (refused.length) this.resetRefusal = { config: this.currentConfig, settings: refused };
      openErrorSnackBar(
        this.snackBar,
        refused.length
          ? retentionRefusal('reset', refused)
          : getApiErrorMessage(error, 'Failed to reset configuration')
      );
      return;
    } finally {
      this.isSaving = false;
      focusAfterRenderIfLost(this.injector, () => this.settingsTitle?.nativeElement);
    }
    // The same state a fresh load of a tenant without overrides returns.
    this.currentConfig = {};
    this.patchForm(this.currentConfig);
    void this.loadInEffect();
    this.snackBar.open('Session configuration reset to defaults', 'Close', {
      duration: 3000,
    });
  }

  /**
   * What to confirm before a save that lets cleanup delete sessions sooner or completely:
   * switching to Full Delete, or a TTL that may be shorter than the one in effect while cleanup
   * may delete. The global SESSION_TTL is not known here, so a first TTL and a cleared one count
   * as possibly shorter. Anonymize keeps the sessions, so their credentials can still be revoked.
   * Undefined when the save needs no confirmation.
   */
  private saveConfirmation(update: UpdateSessionConfigDto): string | undefined {
    const consequences = [
      this.sessionDeletionConsequence(update),
      this.shorterPeriod(update, 'evidenceRetentionSeconds')
        ? 'Presented credentials and their verification results may be removed sooner.'
        : '',
      this.shorterPeriod(update, 'logRetentionSeconds')
        ? 'Session log entries may be deleted sooner.'
        : '',
      update.keepIssuanceRecords === false && this.currentConfig?.keepIssuanceRecords !== false
        ? 'Issuance sessions whose credentials carry a status are no longer kept: they can be deleted, and cleanup deletes them in Full Delete mode.'
        : '',
    ].filter(Boolean);
    if (consequences.length === 0) return undefined;
    return `Save the session settings? ${consequences.join(' ')} This cannot be undone.`;
  }

  /**
   * Switching to Full Delete, or a TTL that may be shorter than the one in effect while cleanup
   * may delete. The global SESSION_TTL is not known here, so a first TTL and a cleared one count
   * as possibly shorter. Anonymize keeps the sessions. Empty when neither applies.
   */
  private sessionDeletionConsequence(update: UpdateSessionConfigDto): string {
    const storedMode = this.currentConfig?.cleanupMode;
    const mode = update.cleanupMode ?? storedMode;
    if (mode === 'anonymize') return '';
    // Undefined stands for the global SESSION_TTL.
    const storedTtl = this.currentConfig?.ttlSeconds || undefined;
    // The TTL in effect after the save: an omitted field keeps the stored one, null clears it.
    const ttl = update.ttlSeconds === undefined ? storedTtl : (update.ttlSeconds ?? undefined);
    const toFullDelete = update.cleanupMode === 'full' && storedMode !== 'full';
    const maybeShorterTtl =
      ttl !== storedTtl &&
      !this.knownNotShorter('ttlSeconds', ttl) &&
      (ttl === undefined || storedTtl === undefined || ttl < storedTtl);
    if (!toFullDelete && !maybeShorterTtl) return '';
    return this.cleanupConsequence(ttl, mode, update.keepIssuanceRecords);
  }

  /**
   * Whether the save may shorten a retention period: a new value below the stored one, or a first
   * or cleared one, since the global default is not known here.
   */
  private shorterPeriod(
    update: UpdateSessionConfigDto,
    field: 'evidenceRetentionSeconds' | 'logRetentionSeconds'
  ): boolean {
    const stored = this.currentConfig?.[field] ?? undefined;
    const next = update[field] === undefined ? stored : (update[field] ?? undefined);
    return (
      next !== stored &&
      !this.knownNotShorter(field, next) &&
      (next === undefined || stored === undefined || next < stored)
    );
  }

  /**
   * Whether the page knows that a period is not shorter than the one in effect, which it loads
   * for a caller without tenant:admin. A cleared period (undefined) is never known.
   */
  private knownNotShorter(field: PeriodField, value: number | undefined): boolean {
    return (
      value !== undefined &&
      !!this.inEffect &&
      !settingsShortenedBy({ [field]: value }, this.inEffect).length
    );
  }

  private resetConfirmation(): string {
    const removed = [
      this.currentConfig?.ttlSeconds
        ? `the TTL of ${this.formatTtl(this.currentConfig.ttlSeconds)}`
        : '',
      RETENTION_FIELDS.some((field) => this.currentConfig?.[field] != null)
        ? 'the evidence, log and issuance record settings'
        : '',
      this.currentConfig?.cleanupMode
        ? `the cleanup mode "${this.cleanupModeLabel(this.currentConfig.cleanupMode)}"`
        : '',
    ].filter(Boolean);
    // After a reset both global defaults apply, and SESSION_CLEANUP_MODE may be Full Delete.
    return (
      `Reset the session settings to the global defaults of this instance? ` +
      `This removes ${joinList(removed)}. ${this.cleanupConsequence(undefined, undefined, null)} ` +
      `This cannot be undone.`
    );
  }

  /**
   * What the next cleanup run does with the given settings, and what that means for the
   * credentials of deleted sessions. An undefined TTL or mode follows the global default, whose
   * value is not known here.
   */
  private cleanupConsequence(
    ttl: number | undefined,
    mode: 'full' | undefined,
    keepIssuanceRecords: boolean | null | undefined
  ): string {
    const age = ttl === undefined ? 'SESSION_TTL' : this.formatTtl(ttl);
    const cleanup =
      mode === 'full'
        ? 'deleted completely'
        : 'cleaned up with SESSION_CLEANUP_MODE, which can delete them completely';
    const keep =
      keepIssuanceRecords === undefined
        ? this.currentConfig?.keepIssuanceRecords
        : keepIssuanceRecords;
    let records =
      ' Issuance sessions whose credentials carry a status are kept and only anonymized';
    if (keep === false) records = '';
    else if (keep === true) records += '.';
    else records += ' unless SESSION_KEEP_ISSUANCE_RECORDS is off.';
    return (
      `From the next cleanup run, sessions older than ${age} are ${cleanup}.${records} ` +
      DELETED_SESSION_CREDENTIALS
    );
  }

  /**
   * Sends only what the user set. An empty TTL is sent as null only to remove
   * a stored override; otherwise unset fields are left out, so they keep
   * following the instance defaults.
   */
  private buildUpdate(): UpdateSessionConfigDto {
    const { ttlSeconds, cleanupMode } = this.configForm.value as {
      ttlSeconds: number | null | '';
      cleanupMode: SessionCleanupMode | null;
    };
    const update: UpdateSessionConfigDto = {};
    if (ttlSeconds !== null && ttlSeconds !== '') {
      update.ttlSeconds = ttlSeconds;
    } else if (this.currentConfig?.ttlSeconds != null) {
      update.ttlSeconds = null;
    }
    if (cleanupMode) {
      update.cleanupMode = cleanupMode;
    }
    for (const field of RETENTION_FIELDS) {
      // A field the caller may not change (keepIssuanceRecords without tenant:admin) is not sent.
      if (this.configForm.get(field)?.disabled) continue;
      const value = this.formValue(field);
      if (value !== null) {
        (update as Record<RetentionField, unknown>)[field] = value;
      } else if (this.currentConfig?.[field] != null) {
        update[field] = null;
      }
    }
    return update;
  }

  private patchForm(config: SessionStorageConfig | null): void {
    this.configForm.patchValue({
      ttlSeconds: config?.ttlSeconds ?? null,
      cleanupMode: config?.cleanupMode ?? null,
      evidenceRetentionSeconds: config?.evidenceRetentionSeconds ?? null,
      logRetentionSeconds: config?.logRetentionSeconds ?? null,
      keepIssuanceRecords: config?.keepIssuanceRecords ?? null,
    });
  }

  /** A retention period, or what applies while none is set. */
  formatPeriod(seconds: number | null | undefined, fallback: string): string {
    return seconds ? this.formatTtl(seconds) : fallback;
  }

  keepIssuanceRecordsLabel(value: boolean | null | undefined): string {
    if (value === true) return 'Keep issuance records';
    if (value === false) return 'Delete them like other sessions';
    return 'Global default (SESSION_KEEP_ISSUANCE_RECORDS of this instance, on unless set)';
  }

  /** Spells the TTL out exactly, for example "1 day 12 hours". */
  formatTtl(seconds?: number | null): string {
    if (!seconds) return 'Global default (SESSION_TTL of this instance)';
    const units: [string, number][] = [
      ['day', 86400],
      ['hour', 3600],
      ['minute', 60],
      ['second', 1],
    ];
    const parts: string[] = [];
    let rest = seconds;
    for (const [unit, size] of units) {
      const count = Math.floor(rest / size);
      if (count > 0) {
        parts.push(this.plural(count, unit));
        rest -= count * size;
      }
    }
    return parts.join(' ') || `${seconds} seconds`;
  }

  cleanupModeLabel(mode?: SessionCleanupMode | null): string {
    return (
      this.cleanupModes.find((m) => m.value === mode)?.label ??
      'Global default (SESSION_CLEANUP_MODE of this instance)'
    );
  }

  private plural(count: number, unit: string): string {
    return `${count} ${unit}${count === 1 ? '' : 's'}`;
  }
}

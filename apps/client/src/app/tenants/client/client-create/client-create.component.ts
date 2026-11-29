import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  Injector,
  OnInit,
  QueryList,
  ViewChild,
  ViewChildren,
} from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators, type FormGroup } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import type { CreateClientDto, UpdateClientDto } from '@eudiplo/sdk-core';
import { ApiService } from '../../../core';
import { JwtService } from '../../../services/jwt.service';
import { type Role, type RoleOption, roleChoices } from '../../../services/role-grants';
import { getApiErrorMessage, type LabelledFailure } from '../../../utils/error-message';
import { MatSelect, MatSelectModule } from '@angular/material/select';
import { MatIconModule } from '@angular/material/icon';
import { MatRadioModule } from '@angular/material/radio';
import { MatTooltipModule } from '@angular/material/tooltip';
import { PresentationManagementService } from '../../../presentation/presentation-config/presentation-management.service';
import { CredentialConfigService } from '../../../issuance/credential-config/credential-config.service';
import { SecretDialogComponent } from '../secret-dialog/secret-dialog.component';
import { ApiClientService } from '../api-client.service';
import { ConfigOwnershipDirective } from '../../../config-portability/config-ownership.directive';
import { ConfigOwnershipNoticeComponent } from '../../../config-portability/config-ownership-notice.component';
import { RoleLockNoticeComponent } from '../../../common/role-lock-notice.component';
import { LoadErrorComponent } from '../../../common/load-error.component';
import { openErrorSnackBar } from '../../../utils/error-snackbar';
import { showFieldsToFix } from '../../../common/field-to-fix.util';
import {
  type SourceLoadState,
  loadSource,
  reportSourceFailures,
} from '../../../common/load-source';
import { focusAfterRenderIfLost } from '../../../common/focus-if-lost.util';
import type { PageWithUnsavedChanges } from '../../../services/unsaved-changes.service';
import { RoleIncludesPipe } from '../../../common/role-includes.pipe';

/** The config lists a client can be restricted to. */
export type ConfigSource = 'presentationConfigs' | 'issuanceConfigs';

/** Where a config select stands: it can be changed only once its source has loaded. */
export type ConfigSourceStatus = SourceLoadState | 'forbidden';

/**
 * Whether a client may use every config of a source ('all', stored as null) or
 * only the listed ones ('list'); an empty list allows none.
 */
export type ConfigAccessMode = 'all' | 'list';

interface ConfigSourceInfo {
  /** Form control holding the client's allowed IDs of this source */
  control: 'allowedPresentationConfigs' | 'allowedIssuanceConfigs';
  /** Form control holding the {@link ConfigAccessMode} of this source */
  modeControl: 'presentationConfigsMode' | 'issuanceConfigsMode';
  title: string;
  label: string;
  /** Roles that may list the source, as the backend checks them; one of them is enough. */
  roles: Role[];
}

const configSources: Record<ConfigSource, ConfigSourceInfo> = {
  presentationConfigs: {
    control: 'allowedPresentationConfigs',
    modeControl: 'presentationConfigsMode',
    title: 'Allowed Verification Configs',
    label: 'verification configs',
    roles: ['presentation:read'],
  },
  issuanceConfigs: {
    control: 'allowedIssuanceConfigs',
    modeControl: 'issuanceConfigsMode',
    title: 'Allowed Credential Configs',
    label: 'credential configs',
    roles: ['issuance:read'],
  },
};

/** The mode of a stored allow-list: null (or absent) allows every config. */
function modeOf(allowList: string[] | null | undefined): ConfigAccessMode {
  return allowList == null ? 'all' : 'list';
}

@Component({
  selector: 'app-client-create',
  imports: [
    RoleIncludesPipe,
    ReactiveFormsModule,
    MatCardModule,
    MatFormFieldModule,
    MatInputModule,
    MatButtonModule,
    MatIconModule,
    MatSelectModule,
    MatRadioModule,
    RouterModule,
    MatTooltipModule,
    MatDialogModule,
    ConfigOwnershipDirective,
    ConfigOwnershipNoticeComponent,
    RoleLockNoticeComponent,
    LoadErrorComponent,
  ],
  templateUrl: './client-create.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './client-create.component.scss',
})
export class ClientCreateComponent implements OnInit, PageWithUnsavedChanges {
  clientForm: FormGroup;
  isSubmitting = false;
  hasPermission = false;

  /**
   * Roles available for selection: the roles the signed-in caller may grant,
   * plus the other roles of the edited client, which stay selected and cannot
   * be changed.
   */
  roleOptions: RoleOption[] = [];
  /** Explains which roles the caller can grant */
  grantHint = '';
  /** Roles of the edited client that the caller neither holds nor may grant */
  unmanageableRoles: string[] = [];
  loaded = false;
  /** While the client to edit loads; the form waits for it. */
  loading = false;
  /** Set when the client to edit could not be loaded; the form stays hidden. */
  loadError = '';
  id?: string | null;

  /** Where focus goes after a successful retry removed the error card with its Retry button. */
  @ViewChild('pageHeading') private readonly pageHeading?: ElementRef<HTMLElement>;
  /** Holds the fields; Save focuses the first invalid one. */
  @ViewChild('formElement', { read: ElementRef })
  private readonly formElement?: ElementRef<HTMLFormElement>;

  readonly configSources = configSources;
  readonly configSourceIds = Object.keys(configSources) as ConfigSource[];

  /** Load state of each config list, so an empty select is not mistaken for "none exist". */
  readonly configLoadState: Record<ConfigSource, SourceLoadState> = {
    presentationConfigs: 'loading',
    issuanceConfigs: 'loading',
  };

  /**
   * Options of each config select: the configs that exist plus the IDs the
   * client has stored, so a stored ID stays visible and selected while its
   * list is not loaded or after its config was deleted.
   */
  configOptions: Record<ConfigSource, string[]> = { presentationConfigs: [], issuanceConfigs: [] };

  private readonly availableConfigs: Record<ConfigSource, string[]> = {
    presentationConfigs: [],
    issuanceConfigs: [],
  };
  private readonly storedConfigs: Record<ConfigSource, string[]> = {
    presentationConfigs: [],
    issuanceConfigs: [],
  };
  /**
   * Whether the caller's roles may read each config list, decided once, so
   * the request, the lock and the hint of a select always agree.
   */
  private readonly listable: Record<ConfigSource, boolean>;

  @ViewChildren(MatSelect, { read: ElementRef })
  private readonly selectElements?: QueryList<ElementRef<HTMLElement>>;
  @ViewChildren('retryButton', { read: ElementRef })
  private readonly retryButtons?: QueryList<ElementRef<HTMLElement>>;
  @ViewChildren('accessGroup', { read: ElementRef })
  private readonly accessGroups?: QueryList<ElementRef<HTMLElement>>;

  private readonly injector = inject(Injector);
  private readonly clientService = inject(ApiClientService);

  constructor(
    private readonly fb: FormBuilder,
    private readonly snackBar: MatSnackBar,
    private readonly router: Router,
    private readonly route: ActivatedRoute,
    private readonly apiService: ApiService,
    private readonly presentationManagementService: PresentationManagementService,
    private readonly credentialConfigService: CredentialConfigService,
    private readonly dialog: MatDialog,
    private readonly jwtService: JwtService
  ) {
    this.clientForm = this.fb.group({
      clientId: ['', [Validators.required, Validators.minLength(1), this.clientIdValidator]],
      description: [''],
      roles: [[], [Validators.required]],
      presentationConfigsMode: ['all' as ConfigAccessMode],
      allowedPresentationConfigs: [[]],
      issuanceConfigsMode: ['all' as ConfigAccessMode],
      allowedIssuanceConfigs: [[]],
    });

    this.roleOptions = roleChoices(this.jwtService.getRoles()).options;
    this.grantHint = this.jwtService.grantHint();
    this.listable = {
      presentationConfigs: this.jwtService.hasRole(configSources.presentationConfigs.roles),
      issuanceConfigs: this.jwtService.hasRole(configSources.issuanceConfigs.roles),
    };
  }
  ngOnInit(): void {
    this.syncConfigLocks();
    void this.loadAvailableConfigs();

    this.id = this.route.snapshot.paramMap.get('id');
    if (this.id) {
      this.loaded = true;
      void this.load(this.id);
    }
  }

  /** Loads the client again after a failed load. */
  retryLoad(): void {
    void this.load(this.id!);
  }

  private async load(id: string): Promise<void> {
    const retrying = this.loadError !== '';
    this.loading = true;
    this.loadError = '';
    try {
      const clientData = await this.clientService.getById(id);
      if (!clientData) {
        this.snackBar.open('Client not found', 'Close', { duration: 3000 });
        this.router.navigate(['../..'], { relativeTo: this.route });
        return;
      }
      // null allows every config, a list (an empty one included) only the listed ones.
      this.clientForm.patchValue({
        ...clientData,
        presentationConfigsMode: modeOf(clientData.allowedPresentationConfigs),
        allowedPresentationConfigs: clientData.allowedPresentationConfigs ?? [],
        issuanceConfigsMode: modeOf(clientData.allowedIssuanceConfigs),
        allowedIssuanceConfigs: clientData.allowedIssuanceConfigs ?? [],
      });
      this.clientForm.get('clientId')?.disable();
      const choices = roleChoices(this.jwtService.getRoles(), clientData.roles ?? []);
      this.roleOptions = choices.options;
      this.unmanageableRoles = choices.unmanageable;
      this.storedConfigs.presentationConfigs = clientData.allowedPresentationConfigs ?? [];
      this.storedConfigs.issuanceConfigs = clientData.allowedIssuanceConfigs ?? [];
      this.updateConfigOptions();
      if (this.unmanageableRoles.length > 0) {
        this.clientForm.disable();
      }
      this.syncConfigLocks();
    } catch (error) {
      this.loadError = getApiErrorMessage(error, 'Failed to load client');
    } finally {
      this.loading = false;
    }
    if (retrying && !this.loadError) {
      focusAfterRenderIfLost(this.injector, () => this.pageHeading?.nativeElement);
    }
  }

  /** Where the select of `source` stands; it can be changed only when 'loaded'. */
  configStatus(source: ConfigSource): ConfigSourceStatus {
    return this.listable[source] ? this.configLoadState[source] : 'forbidden';
  }

  /** Whether the client may use every config of `source` or only the selected ones. */
  configMode(source: ConfigSource): ConfigAccessMode {
    return this.clientForm.get(configSources[source].modeControl)?.value as ConfigAccessMode;
  }

  /** IDs selected for `source`. */
  private selectedConfigs(source: ConfigSource): string[] {
    return (this.clientForm.get(configSources[source].control)?.value as string[] | null) ?? [];
  }

  /** Whether the client is limited to an empty list of `source`, so it may use none of them. */
  allowsNoConfig(source: ConfigSource): boolean {
    return this.configMode(source) === 'list' && this.selectedConfigs(source).length === 0;
  }

  /**
   * Warning shown while `source` is limited to an empty list: what that means
   * for the client, and, while the select can be changed, what to do. The
   * hint stays neutral then, so the page says it once.
   */
  noConfigWarning(source: ConfigSource): string {
    const { label } = configSources[source];
    const consequence = `None selected: the client may use no ${label}, and its requests that use them answer 403.`;
    return this.selectLocked(source)
      ? consequence
      : `${consequence} Select some, or choose all ${label}.`;
  }

  /** Hint for the access of `source`: what the choice means, or why it is locked. */
  configHint(source: ConfigSource): string {
    const { label, roles } = configSources[source];
    const selected = this.selectedConfigs(source);
    const mode = this.configMode(source);
    // What stays while locked; an empty list is left to the warning.
    let kept = '';
    if (mode === 'all') kept = ` The client may use all ${label}.`;
    else if (selected.length > 0) kept = ` The client stays limited to ${selected.join(', ')}.`;
    // The role lock notice above the form says why the whole form is locked.
    if (this.unmanageableRoles.length > 0) return kept.trim();
    switch (this.configStatus(source)) {
      case 'forbidden':
        return `Locked: listing ${label} needs ${roles.join(' or ')}.${kept}`;
      case 'loading':
        return `Loading ${label}…`;
      case 'failed':
        return `Locked: could not load ${label}.${kept}`;
      case 'loaded':
        if (mode === 'all')
          return `The client may use all ${label}, including those created later.`;
        if (selected.length > 0) return `The client may use only the selected ${label}.`;
        return this.configOptions[source].length > 0
          ? `Select the ${label} the client may use.`
          : `No ${label} exist yet. Choose all ${label} to allow those created later.`;
    }
  }

  /** Whether `id` is an ID the client has stored that no longer names an existing config. */
  isMissingConfig(source: ConfigSource, id: string): boolean {
    return this.configLoadState[source] === 'loaded' && !this.availableConfigs[source].includes(id);
  }

  /** Loads one config list again, then moves focus to its select or, failing again, to Retry. */
  async retryConfigs(source: ConfigSource): Promise<void> {
    reportSourceFailures(this.snackBar, [await this.configLoaders[source]()]);
    focusAfterRenderIfLost(this.injector, () => {
      if (this.configStatus(source) !== 'loaded') {
        return this.findBySource(this.retryButtons, source);
      }
      if (this.configMode(source) === 'list') return this.findBySource(this.selectElements, source);
      return (
        this.findBySource(this.accessGroups, source)?.querySelector<HTMLElement>(
          'input[type=radio]:checked'
        ) ?? undefined
      );
    });
  }

  private findBySource(
    elements: QueryList<ElementRef<HTMLElement>> | undefined,
    source: ConfigSource
  ): HTMLElement | undefined {
    return elements?.find((element) => element.nativeElement.dataset['source'] === source)
      ?.nativeElement;
  }

  /** Loaders of the config lists; each records its own state, so one failure leaves the other list usable. */
  private readonly configLoaders: Record<ConfigSource, () => Promise<LabelledFailure | undefined>> =
    {
      presentationConfigs: () =>
        this.loadConfigs('presentationConfigs', async () =>
          (await this.presentationManagementService.loadConfigurations()).map((c) => c.id)
        ),
      issuanceConfigs: () =>
        this.loadConfigs('issuanceConfigs', async () =>
          (await this.credentialConfigService.loadConfigurations()).map((c) => c.id)
        ),
    };

  private async loadConfigs(
    source: ConfigSource,
    load: () => Promise<string[]>
  ): Promise<LabelledFailure | undefined> {
    const failure = await loadSource(
      this.configLoadState,
      source,
      configSources[source].label,
      async () => {
        this.availableConfigs[source] = await load();
      }
    );
    this.updateConfigOptions();
    this.syncConfigLocks();
    return failure;
  }

  /**
   * Loads the config lists the caller's roles may read, each on its own, and
   * names those that failed in one snackbar. A list the caller may not read is
   * not requested; its select stays locked with the stored IDs. A list the
   * user retried meanwhile is left out: its Retry reports its own outcome.
   */
  private async loadAvailableConfigs(): Promise<void> {
    const results = await Promise.all(
      this.configSourceIds
        .filter((source) => this.listable[source])
        .map(async (source) => ({ source, failure: await this.configLoaders[source]() }))
    );
    reportSourceFailures(
      this.snackBar,
      results
        .filter(({ source }) => this.configLoadState[source] === 'failed')
        .map(({ failure }) => failure)
    );
  }

  private updateConfigOptions(): void {
    for (const source of this.configSourceIds) {
      this.configOptions[source] = [
        ...new Set([...this.availableConfigs[source], ...this.storedConfigs[source]]),
      ];
    }
  }

  /**
   * Locks a config select while its list is not loaded, so the IDs the client
   * has stored are sent back as they are instead of being replaced by a
   * choice among options the page does not know. The mode stays open while
   * the list loads or failed to load, since "All" needs no list; it is locked
   * only when the caller may not list the configs or not manage the client.
   * `getRawValue()` still sends a locked control's value.
   */
  private syncConfigLocks(): void {
    for (const source of this.configSourceIds) {
      const { modeControl, control } = configSources[source];
      this.setLocked(modeControl, this.modeLocked(source));
      this.setLocked(control, this.selectLocked(source));
    }
  }

  private setLocked(name: string, locked: boolean): void {
    const control = this.clientForm.get(name);
    if (locked && control?.enabled) {
      control.disable({ emitEvent: false });
    } else if (!locked && control?.disabled) {
      control.enable({ emitEvent: false });
    }
  }

  /** Whether the choice between all and selected configs of `source` is locked. */
  private modeLocked(source: ConfigSource): boolean {
    return this.unmanageableRoles.length > 0 || this.configStatus(source) === 'forbidden';
  }

  /** Whether the ID select of `source` is locked. */
  private selectLocked(source: ConfigSource): boolean {
    return this.unmanageableRoles.length > 0 || this.configStatus(source) !== 'loaded';
  }

  /** The allow-list to send for `source`: null for every config, else the selected IDs, none included. */
  private allowList(source: ConfigSource, rawValue: object): string[] | null {
    const { control, modeControl } = configSources[source];
    const values = rawValue as Record<string, unknown>;
    return values[modeControl] === 'list' ? this.normalizeStringList(values[control]) : null;
  }

  private buildCreateClientPayload(): CreateClientDto {
    const rawValue = this.clientForm.getRawValue() as Partial<CreateClientDto> & {
      clientId?: unknown;
      description?: unknown;
      allowedPresentationConfigs?: unknown;
      allowedIssuanceConfigs?: unknown;
      roles?: string[];
    };
    const clientId = typeof rawValue.clientId === 'string' ? rawValue.clientId.trim() : '';
    const description =
      typeof rawValue.description === 'string' ? rawValue.description.trim() : rawValue.description;

    return {
      clientId,
      description: description || undefined,
      roles: rawValue.roles ?? [],
      allowedPresentationConfigs: this.allowList('presentationConfigs', rawValue),
      allowedIssuanceConfigs: this.allowList('issuanceConfigs', rawValue),
    };
  }

  private buildUpdateClientPayload(): UpdateClientDto {
    const rawValue = this.clientForm.getRawValue() as Partial<UpdateClientDto> & {
      description?: unknown;
      allowedPresentationConfigs?: unknown;
      allowedIssuanceConfigs?: unknown;
      roles?: string[];
    };
    const description =
      typeof rawValue.description === 'string' ? rawValue.description.trim() : rawValue.description;

    return {
      description: description || undefined,
      roles: rawValue.roles ?? [],
      allowedPresentationConfigs: this.allowList('presentationConfigs', rawValue),
      allowedIssuanceConfigs: this.allowList('issuanceConfigs', rawValue),
    };
  }

  private clientIdValidator(control: {
    value: string | null | undefined;
  }): Record<string, boolean> | null {
    const value = control.value?.trim();
    if (!value) {
      return null;
    }

    const validPattern = /^[A-Za-z0-9._:-]+$/;
    return validPattern.test(value) ? null : { invalidClientId: true };
  }

  private normalizeStringList(value: unknown): string[] {
    if (Array.isArray(value)) {
      return value.filter(
        (item): item is string => typeof item === 'string' && item.trim().length > 0
      );
    }

    if (typeof value === 'string' && value.trim().length > 0) {
      return [value.trim()];
    }

    return [];
  }

  /** Save stays focusable while it cannot be used, so its tooltip says why. */
  get saveTooltip(): string {
    if (this.isSubmitting) return 'Saving the client…';
    if (this.unmanageableRoles.length > 0) {
      return 'You cannot change this client: it has roles you neither hold nor may grant';
    }
    return '';
  }

  async onSubmit(): Promise<void> {
    // `disabledInteractive` keeps Save clickable while it looks disabled.
    if (this.isSubmitting || this.unmanageableRoles.length > 0) return;
    if (this.clientForm.invalid) {
      showFieldsToFix(this.clientForm, {
        snackBar: this.snackBar,
        injector: this.injector,
        container: () => this.formElement?.nativeElement,
      });
      return;
    }
    this.isSubmitting = true;

    try {
      if (this.loaded) {
        const payload = this.buildUpdateClientPayload();

        await this.clientService.update(this.id!, payload);
        this.clientForm.markAsPristine();
        this.snackBar.open('Client updated successfully', 'Close', {
          duration: 3000,
        });
        await this.router.navigate(['..'], { relativeTo: this.route });

        //in case user updated its own client, refresh the token
        if (this.apiService.getClientId() === this.id) {
          // A failed refresh retries or ends the session on its own
          void this.apiService.refreshAccessToken().catch(() => undefined);
        }
      } else {
        const payload = this.buildCreateClientPayload();

        const clientData = await this.clientService.create(payload);

        this.clientForm.markAsPristine();
        // Show secret dialog for new clients
        if (clientData?.clientSecret) {
          const dialogRef = this.dialog.open(SecretDialogComponent, {
            data: {
              clientId: clientData.clientId,
              secret: clientData.clientSecret,
              apiUrl: this.apiService.getBaseUrl(),
            },
            width: '500px',
            disableClose: true,
          });

          // Wait for dialog to close before navigating
          dialogRef.afterClosed().subscribe(() => {
            this.router.navigate(['..'], { relativeTo: this.route });
          });
        } else {
          this.snackBar.open('Client created successfully', 'Close', {
            duration: 3000,
          });
          await this.router.navigate(['..'], { relativeTo: this.route });
        }
      }
    } catch (error) {
      openErrorSnackBar(
        this.snackBar,
        getApiErrorMessage(error, `Failed to ${this.loaded ? 'update' : 'create'} client`)
      );
    } finally {
      this.isSubmitting = false;
    }
  }

  hasUnsavedChanges(): boolean {
    return this.clientForm.dirty;
  }

  onCancel(): void {
    this.router.navigate(['../'], { relativeTo: this.route });
  }
}

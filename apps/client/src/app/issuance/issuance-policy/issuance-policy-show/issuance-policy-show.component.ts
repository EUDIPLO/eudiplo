import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  Injector,
  OnInit,
  ViewChild,
} from '@angular/core';
import { DatePipe, NgTemplateOutlet } from '@angular/common';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatIconModule } from '@angular/material/icon';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { MatTableModule } from '@angular/material/table';
import { MatTooltipModule } from '@angular/material/tooltip';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import type { CredentialConfig } from '@eudiplo/sdk-core';
import { focusAfterRenderIfLost } from '../../../common/focus-if-lost.util';
import { LoadErrorComponent } from '../../../common/load-error.component';
import { RoleLockDirective } from '../../../common/role-lock.directive';
import { ConfigDocumentService } from '../../../config-portability/config-document.service';
import { ConfigOwnershipDirective } from '../../../config-portability/config-ownership.directive';
import { ConfigOwnershipNoticeComponent } from '../../../config-portability/config-ownership-notice.component';
import { ISSUANCE_WRITE_ROLES } from '../../../services/resource-roles';
import { copyToClipboard } from '../../../utils/copy-to-clipboard';
import { getApiErrorMessage, hasHttpStatus } from '../../../utils/error-message';
import { openErrorSnackBar } from '../../../utils/error-snackbar';
import { CredentialConfigService } from '../../credential-config/credential-config.service';
import { describeRules, type RuleLine } from '../issuance-policy-rules';
import {
  type IssuancePolicy,
  IssuancePolicyService,
  type IssuancePolicyVersion,
} from '../issuance-policy.service';
import { DocsLinkComponent } from '../../../docs/docs-link.component';

@Component({
  selector: 'app-issuance-policy-show',
  imports: [
    DatePipe,
    NgTemplateOutlet,
    MatButtonModule,
    MatCardModule,
    MatIconModule,
    MatSnackBarModule,
    MatTableModule,
    MatTooltipModule,
    RouterModule,
    ConfigOwnershipDirective,
    ConfigOwnershipNoticeComponent,
    LoadErrorComponent,
    RoleLockDirective,
    DocsLinkComponent,
  ],
  templateUrl: './issuance-policy-show.component.html',
  styleUrl: './issuance-policy-show.component.scss',
  changeDetection: ChangeDetectionStrategy.Eager,
})
export class IssuancePolicyShowComponent implements OnInit {
  /** Changing and deleting a policy needs issuance:manage; reading it needs issuance:read. */
  readonly writeRoles = ISSUANCE_WRITE_ROLES;

  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly snackBar = inject(MatSnackBar);
  private readonly service = inject(IssuancePolicyService);
  private readonly credentialConfigs = inject(CredentialConfigService);
  private readonly configDocuments = inject(ConfigDocumentService);
  private readonly injector = inject(Injector);

  @ViewChild('pageHeading', { read: ElementRef })
  private readonly pageHeading?: ElementRef<HTMLElement>;

  readonly versionColumns = ['version', 'oid', 'createdAt', 'rules', 'actions'];
  readonly id = this.route.snapshot.paramMap.get('id')!;
  /** The version a link asked for, such as the one a session recorded; its rules open below. */
  readonly requestedVersion = Number(
    this.route.snapshot.queryParamMap?.get('version') ?? Number.NaN
  );
  policy?: IssuancePolicy;
  /** The rules of the current version, as the page lists them. */
  rules: RuleLine[] = [];
  /** Set when the policy could not be loaded, so the page is not left blank. */
  loadError = '';
  /** True while a delete request runs, so it is not sent twice. */
  deleting = false;
  /** Set when the reader chose the current version over the one a link asked for. */
  showsCurrentByChoice = false;
  /** The policy is gone, but its stored versions remain, for sessions that recorded one. */
  deleted = false;

  /** Every stored version, newest first. */
  versions: IssuancePolicyVersion[] = [];
  versionsLoading = false;
  versionsError = '';
  /** The version whose rules show below the history table. */
  openVersion?: IssuancePolicyVersion;

  /** Credential configurations that name this policy. */
  usedBy: CredentialConfig[] = [];
  referencesLoading = false;
  referencesFailed = false;

  ngOnInit(): void {
    void this.load();
  }

  async load(): Promise<void> {
    const retrying = this.loadError !== '';
    this.loadError = '';
    try {
      const policy = await this.service.getById(this.id);
      this.policy = policy;
      this.rules = describeRules(policy.rules);
      // The retry removed the error card with its focused Retry button.
      if (retrying) focusAfterRenderIfLost(this.injector, () => this.pageHeading?.nativeElement);
      await Promise.all([this.loadVersions(), this.loadReferences()]);
    } catch (error) {
      if (this.policy) return;
      // A deleted policy keeps its versions; show them instead of only the 404.
      if (hasHttpStatus(error, 404)) {
        await this.loadVersions();
        if (this.versions.length) {
          this.deleted = true;
          if (retrying)
            focusAfterRenderIfLost(this.injector, () => this.pageHeading?.nativeElement);
          return;
        }
      }
      this.loadError = getApiErrorMessage(error, 'Failed to load issuance policy');
    }
  }

  async loadVersions(): Promise<void> {
    this.versionsLoading = true;
    this.versionsError = '';
    try {
      this.versions = await this.service.getVersions(this.id);
      // A reload keeps the open version open; the first load opens the one a link asked for.
      const open = this.openVersion?.version ?? this.requestedVersion;
      this.openVersion = this.versions.find((version) => version.version === open);
    } catch (error) {
      this.versionsError = getApiErrorMessage(error, 'Failed to load the version history');
    } finally {
      this.versionsLoading = false;
    }
  }

  async loadReferences(): Promise<void> {
    this.referencesLoading = true;
    this.referencesFailed = false;
    try {
      const configs = await this.credentialConfigs.loadConfigurations();
      this.usedBy = configs.filter((config) => config.policyId === this.id);
    } catch {
      this.referencesFailed = true;
    } finally {
      this.referencesLoading = false;
    }
  }

  /**
   * True while the page shows an earlier version a link asked for, such as the one a session
   * recorded, in place of the current rules.
   */
  get showsRecordedVersion(): boolean {
    return (
      !!this.policy &&
      Number.isInteger(this.requestedVersion) &&
      this.requestedVersion !== this.policy.version &&
      !this.showsCurrentByChoice &&
      !this.requestedVersionMissing
    );
  }

  /** The stored version the link asked for, once the history has loaded. */
  get recordedVersion(): IssuancePolicyVersion | undefined {
    return this.versions.find((version) => version.version === this.requestedVersion);
  }

  /** The link asked for a version the loaded history does not hold. */
  get requestedVersionMissing(): boolean {
    return (
      Number.isInteger(this.requestedVersion) &&
      !this.versionsLoading &&
      !this.versionsError &&
      this.versions.length > 0 &&
      !this.recordedVersion
    );
  }

  showCurrentVersion(): void {
    this.showsCurrentByChoice = true;
  }

  /** The rules of a stored version, as the page lists them. */
  versionRules(version: IssuancePolicyVersion): RuleLine[] {
    return describeRules(version.rules);
  }

  /** Shows the rules of a version below the table, or hides them when they show. */
  toggleVersion(version: IssuancePolicyVersion): void {
    this.openVersion = this.openVersion?.version === version.version ? undefined : version;
  }

  /** The policy as messages name it: its description and ID, or its ID alone. */
  private policyName(): string {
    const description = this.policy?.description;
    return description ? `"${description}" (${this.id})` : `"${this.id}"`;
  }

  /**
   * Why the backend would refuse the delete, when this page already sees credential
   * configurations that name the policy; undefined otherwise.
   */
  deleteBlockedReason(): string | undefined {
    if (!this.usedBy.length) return undefined;
    const names = this.usedBy.map((config) => config.id).join(', ');
    const configs = this.usedBy.length === 1 ? 'credential config' : 'credential configs';
    return (
      `Issuance policy ${this.policyName()} is still named by ${configs} ${names}.` +
      ' Remove the policy from them before deleting it.'
    );
  }

  deleteQuestion(): string {
    return (
      `Delete issuance policy ${this.policyName()} with its version history? If a credential` +
      ' config names it, the delete is refused. This cannot be undone.'
    );
  }

  async delete(): Promise<void> {
    // Whether the delete is blocked depends on the references, so it waits until they are known.
    if (this.deleting || this.referencesLoading) return;
    const blocked = this.deleteBlockedReason();
    if (blocked) {
      openErrorSnackBar(this.snackBar, blocked);
      return;
    }
    if (!confirm(this.deleteQuestion())) return;
    this.deleting = true;
    try {
      await this.service.delete(this.id);
      this.snackBar.open('Issuance policy deleted', 'Close', { duration: 3000 });
      await this.router.navigate(['/issuance-policies']);
    } catch (error) {
      this.deleting = false;
      openErrorSnackBar(
        this.snackBar,
        getApiErrorMessage(error, 'Error deleting the issuance policy')
      );
      // The backend found references this page did not show; show its current state.
      if (hasHttpStatus(error, 409)) void this.loadReferences();
    }
  }

  async copyOid(oid: string): Promise<void> {
    await copyToClipboard(
      this.snackBar,
      oid,
      'OID copied to clipboard',
      'Could not copy the OID. Select it in the OID row and copy it by hand.'
    );
  }

  /** True while the configuration document is being downloaded. */
  get downloadingConfig(): boolean {
    return this.configDocuments.isDownloading('IssuancePolicy', this.id);
  }

  async download(): Promise<void> {
    await this.configDocuments.downloadWithFeedback('IssuancePolicy', this.id);
  }
}

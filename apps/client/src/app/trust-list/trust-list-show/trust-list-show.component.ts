import { CommonModule, DatePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  Injector,
  OnInit,
  ViewChild,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatExpansionModule } from '@angular/material/expansion';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { MatTabsModule } from '@angular/material/tabs';
import { MatTooltipModule } from '@angular/material/tooltip';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import {
  CredentialConfig,
  PresentationConfig,
  TrustList,
  TrustListVersion,
  trustListControllerDeleteTrustList,
  trustListControllerGetTrustList,
  trustListControllerGetTrustListVersions,
} from '@eudiplo/sdk-core';
import { FormControl } from '@angular/forms';
import { ApiService } from '../../core';
import { emailValidators } from '../trust-list-edit/trust-list-electronic-address';
import { CredentialConfigService } from '../../issuance/credential-config/credential-config.service';
import { IssuanceConfigNotReadComponent } from '../../issuance/issuance-config/issuance-config-not-read.component';
import {
  type IssuanceConfigReferenceLookup,
  IssuanceConfigService,
} from '../../issuance/issuance-config/issuance-config.service';
import { PresentationManagementService } from '../../presentation/presentation-config/presentation-management.service';
import { ConfigOwnershipDirective } from '../../config-portability/config-ownership.directive';
import { ConfigOwnershipNoticeComponent } from '../../config-portability/config-ownership-notice.component';
import { focusAfterRenderIfLost } from '../../common/focus-if-lost.util';
import { LoadErrorComponent } from '../../common/load-error.component';
import { FrontendConfigService } from '../../services/frontend-config.service';
import { JwtService } from '../../services/jwt.service';
import { trustListUrl } from '../../utils/public-url';
import { getApiErrorMessage, hasHttpStatus, refusalSentence } from '../../utils/error-message';
import { openErrorSnackBar } from '../../utils/error-snackbar';
import { copyToClipboard } from '../../utils/copy-to-clipboard';
import { ConfigDocumentService } from '../../config-portability/config-document.service';
import {
  credentialConfigReferencesTrustList,
  issuanceConfigReferencesTrustList,
  type WalletProviderTrustListSource,
  presentationConfigReferencesTrustList,
} from '../trust-list-reference';
import { RoleLockDirective } from '../../common/role-lock.directive';
import { IDENTIFIER_FIELDS, TRUST_LIST_PROFILE_OPTIONS } from '../trust-list-profile';
import { SHARED_WRITE_ROLES } from '../../services/resource-roles';
import {
  type TrustListReferencesFound,
  trustListOtherSideReason,
  trustListUses,
  trustListUsesBySide,
} from '../trust-list-other-side';
import { RestrictionNoticeComponent } from '../../common/restriction-notice.component';
import { DocsLinkComponent } from '../../docs/docs-link.component';

/** `errorCode` of the 409 that refuses a delete while configurations reference the list. */
const TRUST_LIST_IN_USE = 'TRUST_LIST_IN_USE';

interface EntityInfo {
  name: string;
  tradeName?: string;
  memberState?: string;
  lang?: string;
  uri?: string;
  country?: string;
  locality?: string;
  postalCode?: string;
  streetAddress?: string;
  contactUri?: string;
  website?: string;
  phone?: string;
}

/** Only on an entity of a wallet providers list, and of a mixed list stored by 10.x. */
interface EntityProfileFields {
  walletSolution?: { name: string; uniqueIdentifier: string };
  providerType?: string;
}

interface InternalEntity extends EntityProfileFields {
  type: 'internal';
  issuerKeyChainId: string;
  revocationKeyChainId: string;
  info: EntityInfo;
}

interface ExternalEntity extends EntityProfileFields {
  type: 'external';
  issuerCertPem: string;
  revocationCertPem: string;
  info: EntityInfo;
}

type TrustListEntity = InternalEntity | ExternalEntity;

@Component({
  selector: 'app-trust-list-show',
  imports: [
    CommonModule,
    DatePipe,
    MatSnackBarModule,
    MatButtonModule,
    MatCardModule,
    MatExpansionModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatTabsModule,
    MatTooltipModule,
    RouterModule,
    ConfigOwnershipDirective,
    RoleLockDirective,
    ConfigOwnershipNoticeComponent,
    IssuanceConfigNotReadComponent,
    LoadErrorComponent,
    RestrictionNoticeComponent,
    DocsLinkComponent,
  ],
  templateUrl: './trust-list-show.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './trust-list-show.component.scss',
})
export class TrustListShowComponent implements OnInit {
  /** Creating, changing and deleting it needs issuance:manage or presentation:manage; reading needs less. */
  readonly writeRoles = SHARED_WRITE_ROLES;

  /** How the page names the profile of the list. */
  get profileLabel(): string {
    const profile = this.trustList?.profile ?? 'eaa-providers';
    return TRUST_LIST_PROFILE_OPTIONS.find((option) => option.value === profile)?.label ?? profile;
  }

  /**
   * Whether the entity was a wallet provider of a list that mixed them with attestation providers
   * in 10.x, which keeps its `providerType` until the list is split.
   */
  isLegacyWalletProvider(entity: TrustListEntity): boolean {
    return (
      !!this.trustList?.upgradeIssues?.some((issue) => issue.code === 'TRUST_LIST_PROFILE_MIXED') &&
      entity.providerType === 'wallet-provider'
    );
  }

  /**
   * Where the previous versions are published: the scheme's URI, else, for a PID or wallet
   * providers list, the public endpoint EUDIPLO serves them at.
   */
  get previousVersionsUri(): string {
    const own = this.trustList?.scheme?.previousVersionsUri;
    if (own) return own;
    const profile = this.trustList?.profile;
    return profile && profile !== 'eaa-providers' && this.publicUrl
      ? `${this.publicUrl}/versions`
      : '';
  }

  /** The scheme operator's postal address in one line, without empty parts. */
  operatorAddressLine(address: {
    streetAddress: string;
    postalCode?: string;
    locality?: string;
    country: string;
  }): string {
    const place = [address.postalCode, address.locality].filter(Boolean).join(' ');
    return [address.streetAddress, place, address.country].filter(Boolean).join(', ');
  }

  /** The scheme operator's electronic address in one line, without empty parts. */
  operatorContactLine(address: { contactUri: string; website: string; phone?: string }): string {
    return [address.contactUri, address.website, address.phone].filter(Boolean).join(' · ');
  }

  /** The identifiers an eaa-providers list publishes instead of the EUDIPLO-defined defaults. */
  get identifierOverrides(): { label: string; value: string }[] {
    const identifiers = this.trustList?.identifiers;
    if (!identifiers) return [];
    return IDENTIFIER_FIELDS.filter((field) => identifiers[field.key]).map((field) => ({
      label: field.label,
      value: identifiers[field.key]!,
    }));
  }

  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly snackBar = inject(MatSnackBar);
  private readonly apiService = inject(ApiService);
  private readonly credentialConfigService = inject(CredentialConfigService);
  private readonly issuanceConfigService = inject(IssuanceConfigService);
  private readonly presentationService = inject(PresentationManagementService);
  private readonly frontendConfigService = inject(FrontendConfigService);
  private readonly jwtService = inject(JwtService);
  private readonly configDocuments = inject(ConfigDocumentService);
  private readonly injector = inject(Injector);

  @ViewChild('pageHeading', { read: ElementRef })
  private readonly pageHeading?: ElementRef<HTMLElement>;

  trustList?: TrustList;
  entities: TrustListEntity[] = [];
  versions: TrustListVersion[] = [];
  publicUrl = '';
  /**
   * True when the backend did not report its public URL and publicUrl uses the instance URL
   * the admin signed in with instead, which wallets may not reach.
   */
  publicUrlIsInstanceUrl = false;
  relatedCredentialConfigs: CredentialConfig[] = [];
  relatedCredentialConfigsLoading = false;
  relatedCredentialConfigsFailed = false;
  relatedPresentationConfigs: PresentationConfig[] = [];
  relatedPresentationConfigsLoading = false;
  relatedPresentationConfigsFailed = false;
  /** Whether the issuance configuration checks wallet attestations against the list. */
  issuanceConfigReferences = false;
  issuanceConfigLoading = false;
  issuanceConfigFailed = false;
  /** Set when the list could not be loaded, so the page is not left blank. */
  loadError = '';
  /** True while a delete request runs, so it is not sent twice. */
  deleting = false;
  private readonly id: string;

  constructor() {
    this.id = this.route.snapshot.paramMap.get('id')!;
  }

  ngOnInit(): void {
    this.load();
  }

  load(): void {
    const retrying = this.loadError !== '';
    this.loadError = '';
    trustListControllerGetTrustList({ path: { id: this.id } }).then(
      async (res) => {
        this.trustList = res.data;
        // The retry removed the error card with its focused Retry button.
        if (retrying) {
          focusAfterRenderIfLost(this.injector, () => this.pageHeading?.nativeElement);
        }
        this.parseEntities();
        this.loadVersions(this.id);
        void this.buildPublicUrl();
        await Promise.all([
          this.loadRelatedCredentialConfigs(),
          this.loadRelatedPresentationConfigs(),
          this.loadIssuanceConfigReference(),
        ]);
      },
      (error) => {
        this.loadError = getApiErrorMessage(error, 'Failed to load trust list');
      }
    );
  }

  private parseEntities(): void {
    if (this.trustList?.entityConfig) {
      this.entities = this.trustList.entityConfig as unknown as TrustListEntity[];
    }
  }

  private loadVersions(id: string): void {
    trustListControllerGetTrustListVersions({ path: { id } }).then(
      (res) => {
        this.versions = res.data ?? [];
      },
      () => {
        // Version history not critical, just log
        console.warn('Could not load version history');
      }
    );
  }

  isInternalEntity(entity: TrustListEntity): entity is InternalEntity {
    return entity.type === 'internal';
  }

  /** Whether a stored `contactUri` is an e-mail address; lists stored before 10.0 may hold a URL. */
  isEmail(contactUri: string): boolean {
    return emailValidators.every((validator) => !validator(new FormControl(contactUri)));
  }

  /** The link for an entity's e-mail address, which is stored bare or as a mailto: URI. */
  mailtoUri(contactUri: string): string {
    return contactUri.startsWith('mailto:') ? contactUri : `mailto:${contactUri}`;
  }

  isExternalEntity(entity: TrustListEntity): entity is ExternalEntity {
    return entity.type === 'external';
  }

  getTrustedEntitiesCount(): number {
    const data = this.trustList?.data as { LoTE?: { TrustedEntitiesList?: unknown[] } } | undefined;
    return data?.LoTE?.TrustedEntitiesList?.length ?? 0;
  }

  /**
   * Wallets fetch the list under the backend's PUBLIC_URL, not under the instance URL used to
   * sign in. Backends that do not report it get the instance URL with a warning.
   */
  private async buildPublicUrl(): Promise<void> {
    const trustList = this.trustList;
    if (!trustList) return;
    const publicUrl = (await this.frontendConfigService.getConfig())?.publicUrl;
    this.publicUrlIsInstanceUrl = !publicUrl;
    this.publicUrl = trustListUrl(
      publicUrl ?? this.apiService.getBaseUrl() ?? '',
      trustList.tenantId,
      trustList.id
    );
  }

  /** Credential configs, and so their references to this list, need `issuance:read`. */
  get canReadCredentialConfigs(): boolean {
    return this.jwtService.hasRole('issuance:read');
  }

  private async loadRelatedCredentialConfigs(): Promise<void> {
    const trustList = this.trustList;
    if (!trustList || !this.canReadCredentialConfigs) return;

    this.relatedCredentialConfigsLoading = true;
    this.relatedCredentialConfigsFailed = false;
    try {
      const allConfigs = await this.credentialConfigService.loadConfigurations();
      this.relatedCredentialConfigs = allConfigs.filter((config) =>
        credentialConfigReferencesTrustList(config, trustList)
      );
    } catch {
      this.relatedCredentialConfigsFailed = true;
    } finally {
      this.relatedCredentialConfigsLoading = false;
    }
  }

  /** Presentation configs, and so their DCQL trust references, need `presentation:read`. */
  get canReadPresentationConfigs(): boolean {
    return this.jwtService.hasRole('presentation:read');
  }

  private async loadRelatedPresentationConfigs(): Promise<void> {
    const trustList = this.trustList;
    if (!trustList || !this.canReadPresentationConfigs) return;

    this.relatedPresentationConfigsLoading = true;
    this.relatedPresentationConfigsFailed = false;
    try {
      const allConfigs = await this.presentationService.loadConfigurations();
      this.relatedPresentationConfigs = allConfigs.filter((config) =>
        presentationConfigReferencesTrustList(config, trustList)
      );
    } catch {
      this.relatedPresentationConfigsFailed = true;
    } finally {
      this.relatedPresentationConfigsLoading = false;
    }
  }

  /**
   * Whether the issuance configuration is looked up: only for a caller who reads it without
   * managing it. Otherwise the page says why it shows no answer.
   */
  get issuanceConfigLookup(): IssuanceConfigReferenceLookup {
    return this.issuanceConfigService.referenceLookup;
  }

  /** Whether the issuance configuration checks wallet attestations against the list. */
  private async loadIssuanceConfigReference(): Promise<void> {
    const trustList = this.trustList;
    this.issuanceConfigReferences = false;
    this.issuanceConfigFailed = false;
    if (!trustList || this.issuanceConfigLookup !== 'read') return;
    this.issuanceConfigLoading = true;
    try {
      const config = (await this.issuanceConfigService.getConfigForReferences()) as
        WalletProviderTrustListSource | undefined;
      this.issuanceConfigReferences = issuanceConfigReferencesTrustList(config, trustList);
    } catch {
      this.issuanceConfigFailed = true;
    } finally {
      this.issuanceConfigLoading = false;
    }
  }

  /**
   * What this page sees referencing the list. Kinds the
   * caller cannot read, or that are still loading or failed to load, count as none.
   */
  private referencesFound(): TrustListReferencesFound {
    const credentialConfigsKnown =
      this.canReadCredentialConfigs &&
      !this.relatedCredentialConfigsLoading &&
      !this.relatedCredentialConfigsFailed;
    const verificationConfigsKnown =
      this.canReadPresentationConfigs &&
      !this.relatedPresentationConfigsLoading &&
      !this.relatedPresentationConfigsFailed;
    return {
      credentialConfigs: credentialConfigsKnown ? this.relatedCredentialConfigs.length : 0,
      issuanceConfig: this.issuanceConfigReferences,
      verificationConfigs: verificationConfigsKnown ? this.relatedPresentationConfigs.length : 0,
    };
  }

  /** Whether the caller changes trust lists at all; a reader's Edit is locked. */
  get canChange(): boolean {
    return this.jwtService.hasRole(this.writeRoles);
  }

  /**
   * The configs this page sees referencing the list, of a side the caller does not manage: the
   * backend then refuses to update the list. Empty for a caller that changes nothing, whose Edit
   * is locked. Configs the caller cannot read are not seen here. '' when the page sees no such
   * config.
   */
  get otherSideNotice(): string {
    return this.canChange
      ? trustListOtherSideReason(
          (role) => this.jwtService.hasRole(role),
          trustListUsesBySide(this.referencesFound())
        )
      : '';
  }

  /** The list as messages name it: its description and ID, or its ID alone. */
  private listName(): string {
    const description = this.trustList?.description;
    return description ? `"${description}" (${this.id})` : `"${this.id}"`;
  }

  /**
   * Why the backend would refuse the delete, when this page already sees configs that reference
   * the list; undefined otherwise.
   */
  deleteBlockedReason(): string | undefined {
    const uses = trustListUses(this.referencesFound());
    if (!uses) return undefined;
    return (
      `Trust list ${this.listName()} is still referenced by ${uses}.` +
      ' Remove these references before deleting it.'
    );
  }

  /**
   * Asks before deleting a list that this page sees no references to. References it cannot see,
   * still loading, not readable with the caller's roles or in an issuance configuration it did
   * not look up, make the backend refuse the delete and name them.
   */
  deleteQuestion(): string {
    return (
      `Delete trust list ${this.listName()}? If a configuration still references it, the delete` +
      ' is refused and the configurations are named. This cannot be undone.'
    );
  }

  async copyUrl(): Promise<void> {
    await copyToClipboard(
      this.snackBar,
      this.publicUrl,
      'Trust List URL copied to clipboard',
      'Could not copy the URL. Select it in the Trust List URL field and copy it by hand.'
    );
  }

  /**
   * What the backend said when it refused the last delete because configurations reference
   * the list (`TRUST_LIST_IN_USE`); '' otherwise. Kept on the page, since it names what the
   * page did not find, such as an issuance configuration it did not look into.
   */
  deleteRefusal = '';

  delete() {
    // `disabledInteractive` keeps Delete clickable while it looks disabled.
    if (this.deleting) return;
    const blocked = this.deleteBlockedReason();
    if (blocked) {
      openErrorSnackBar(this.snackBar, blocked);
      return;
    }
    if (!confirm(this.deleteQuestion())) {
      return;
    }
    this.deleting = true;
    // It describes the last delete, so it goes when another one starts.
    this.deleteRefusal = '';
    trustListControllerDeleteTrustList({ path: { id: this.id } }).then(
      () => {
        this.snackBar.open('Trust list deleted', 'Close', { duration: 3000 });
        this.router.navigate(['/trust-list']);
      },
      (error) => {
        this.deleting = false;
        this.deleteRefusal = refusalSentence(
          error,
          TRUST_LIST_IN_USE,
          'Configurations still reference this trust list.'
        );
        openErrorSnackBar(this.snackBar, getApiErrorMessage(error, 'Error deleting trust list'));
        // The backend found references this page did not show; show its current state.
        if (hasHttpStatus(error, 409)) {
          void this.loadRelatedCredentialConfigs();
          void this.loadRelatedPresentationConfigs();
          void this.loadIssuanceConfigReference();
        }
      }
    );
  }

  /** True while the configuration document is being downloaded. */
  get downloadingConfig(): boolean {
    return this.configDocuments.isDownloading('TrustList', this.id);
  }

  /**
   * Downloads the configuration as a document that the config folder and
   * configuration bundles import.
   */
  async download(): Promise<void> {
    await this.configDocuments.downloadWithFeedback('TrustList', this.id);
  }
}

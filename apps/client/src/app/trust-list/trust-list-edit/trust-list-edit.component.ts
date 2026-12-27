import { CommonModule } from '@angular/common';
import {
  Component,
  OnInit,
  ChangeDetectionStrategy,
  ElementRef,
  HostListener,
  Injector,
  QueryList,
  ViewChild,
  ViewChildren,
} from '@angular/core';
import {
  type AbstractControl,
  FormArray,
  FormControl,
  FormGroup,
  FormGroupDirective,
  ReactiveFormsModule,
  type ValidationErrors,
  Validators,
} from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { ErrorStateMatcher } from '@angular/material/core';
import { MatCardModule } from '@angular/material/card';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatRadioModule } from '@angular/material/radio';
import { MatExpansionModule, MatExpansionPanel } from '@angular/material/expansion';
import { MatDividerModule } from '@angular/material/divider';
import { ActivatedRoute, type Params, Router, RouterModule } from '@angular/router';
import {
  keyChainControllerGetAll,
  trustListControllerCreateTrustList,
  trustListControllerGetTrustList,
  trustListControllerUpdateTrustList,
  type KeyChainResponseDto,
  type TrustList,
} from '@eudiplo/sdk-core';
import {
  isTrustListCountryCode,
  isTrustListEntityUri,
  TRUST_LIST_COUNTRY_MESSAGE,
} from '@eudiplo/config-format/trust-list-entity-info.js';
import {
  TRUST_LIST_IDENTIFIER_KEYS,
  TRUST_LIST_MEMBER_STATE_MESSAGE,
  TRUST_LIST_MEMBER_STATES,
  type TrustListProfile,
} from '@eudiplo/config-format/trust-list-profile.js';
import { IssuanceConfigNotReadComponent } from '../../issuance/issuance-config/issuance-config-not-read.component';
import {
  type IssuanceConfigLookup,
  IssuanceConfigService,
} from '../../issuance/issuance-config/issuance-config.service';
import { IDENTIFIER_FIELDS, TRUST_LIST_PROFILE_OPTIONS } from '../trust-list-profile';
import { CertificateInputComponent } from '../../utils/certificate-input/certificate-input.component';
import { certificatePem } from '../../utils/certificate-validator';
import { ConfigOwnershipDirective } from '../../config-portability/config-ownership.directive';
import { ConfigOwnershipNoticeComponent } from '../../config-portability/config-ownership-notice.component';
import { getApiErrorMessage, refusalSentence } from '../../utils/error-message';
import { openErrorSnackBar } from '../../utils/error-snackbar';
import { referencedByOtherSide } from '../../common/other-side';
import { RestrictionNoticeComponent } from '../../common/restriction-notice.component';
import { type ConfigurationSide, SIDE_MANAGE_ROLE } from '../../services/resource-roles';
import {
  lookUpIssuanceConfigReference,
  trustListOtherSideReason,
  trustListUsesSeen,
} from '../trust-list-other-side';
import { fieldErrorMessage, showIssuesAtFields } from '../../utils/form-errors';
import { focusAfterRenderIfLost, focusRowAfterRemoval } from '../../common/focus-if-lost.util';
import {
  fieldsToFixMessage,
  focusFieldToFix,
  sectionsWithErrors,
} from '../../common/field-to-fix.util';
import { LoadErrorComponent } from '../../common/load-error.component';
import {
  ELECTRONIC_ADDRESS_MESSAGES,
  electronicAddressControls,
  emailValidators,
  phoneValidators,
  readElectronicAddress,
  websiteValidators,
} from './trust-list-electronic-address';
import { fromFormQueryParams } from '../../common/return-to-form';
import type { PageWithUnsavedChanges } from '../../services/unsaved-changes.service';
import { JwtService } from '../../services/jwt.service';
import { KEY_ADMIN_ROLE } from '../../key-management/key-chain.service';
import { DocsLinkComponent } from '../../docs/docs-link.component';

/** The message set of each electronic address control. */
const ELECTRONIC_ADDRESS_FIELDS = {
  infoContactUri: 'email',
  infoWebsite: 'website',
  infoPhone: 'phone',
} as const;

/** An absolute URI in serialized form, by the rule the API applies to URI fields. */
const absoluteUri = (control: AbstractControl): ValidationErrors | null => {
  const value: unknown = control.value;
  return typeof value !== 'string' || !value || isTrustListEntityUri(value) ? null : { uri: true };
};

/** A country code the API accepts: ISO 3166-1 alpha-2 in capitals, with UK, EL and EU. */
const trustListCountry = (control: AbstractControl): ValidationErrors | null => {
  const value: unknown = control.value;
  return typeof value !== 'string' || !value || isTrustListCountryCode(value)
    ? null
    : { country: true };
};

/** An EU Member State code, as TEInformationURI names it (GR for Greece). */
const memberState = (control: AbstractControl): ValidationErrors | null => {
  const value: unknown = control.value;
  return typeof value !== 'string' || !value || TRUST_LIST_MEMBER_STATES.includes(value)
    ? null
    : { memberState: true };
};

/** The form label of each entity field an upgrade issue names, by its API path. */
const UPGRADE_FIELD_LABELS: Readonly<Record<string, string>> = {
  walletSolution: 'Wallet Solution',
  'info.memberState': 'Member State',
  'info.country': 'Country',
  'info.phone': 'Telephone',
  'info.streetAddress': 'Street Address',
  'info.uri': 'Information URI',
};

/** Under a country field whose code the API does not accept. */
const COUNTRY_MESSAGE = TRUST_LIST_COUNTRY_MESSAGE;

/** Common info fields for both internal and external entities */
interface EntityInfoForm {
  walletSolutionName: FormControl<string>;
  walletSolutionUniqueIdentifier: FormControl<string>;
  infoName: FormControl<string>;
  infoLang: FormControl<string>;
  infoUri: FormControl<string>;
  infoTradeName: FormControl<string>;
  infoMemberState: FormControl<string>;
  infoCountry: FormControl<string>;
  infoLocality: FormControl<string>;
  infoPostalCode: FormControl<string>;
  infoStreetAddress: FormControl<string>;
  infoContactUri: FormControl<string>;
  infoWebsite: FormControl<string>;
  infoPhone: FormControl<string>;
}

interface InternalEntityForm extends EntityInfoForm {
  type: FormControl<'internal'>;
  issuerKeyChainId: FormControl<string>;
  revocationKeyChainId: FormControl<string>;
}

interface ExternalEntityForm extends EntityInfoForm {
  type: FormControl<'external'>;
  issuerCertPem: FormControl<string>;
  revocationCertPem: FormControl<string>;
}

/**
 * The key chain selects of this page, by the usage type they are for: an entity's issuer
 * (`attestation`) and revocation (`statusList`) key chain, and the trust list's own (`trustList`).
 */
type TrustListKeyChainUsage = 'attestation' | 'statusList' | 'trustList';

/** How hints and options name the key chains a select accepts, in the words of the Keys pages. */
const KEY_CHAIN_USAGE_NAMES: Record<TrustListKeyChainUsage, string> = {
  attestation: 'credential signing',
  statusList: 'status list or credential signing',
  trustList: 'trust list',
};

/**
 * `errorCode` of the 409 that refuses to take the wallet providers from a list the issuance
 * configuration checks wallet attestations against.
 */
const TRUST_LIST_PROFILE_IN_USE = 'TRUST_LIST_PROFILE_IN_USE';

/** What such a refusal means, for a response without a message. */
const PROFILE_IN_USE =
  'The issuance configuration checks wallet and key attestations against this list. Remove the list there first, or keep Wallet providers.';

/** What Profile and a refused Save say when the form read that reference itself. */
const WALLET_REFERENCE_REFUSES =
  'The issuance configuration checks wallet and key attestations against this list, so saving it without Wallet providers is refused until the issuance configuration no longer references the list.';

/** How a create link names the usage type of the key chain it creates for a select of a usage. */
const CREATED_KEY_CHAIN_NAMES: Record<TrustListKeyChainUsage, string> = {
  attestation: 'credential signing',
  statusList: 'status list',
  trustList: 'trust list',
};

@Component({
  selector: 'app-trust-list-edit',
  imports: [
    CommonModule,
    MatCardModule,
    MatButtonModule,
    MatIconModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    MatSnackBarModule,
    MatTooltipModule,
    MatRadioModule,
    MatExpansionModule,
    MatDividerModule,
    ReactiveFormsModule,
    RouterModule,
    CertificateInputComponent,
    ConfigOwnershipDirective,
    ConfigOwnershipNoticeComponent,
    IssuanceConfigNotReadComponent,
    RestrictionNoticeComponent,
    LoadErrorComponent,
    DocsLinkComponent,
  ],
  templateUrl: './trust-list-edit.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './trust-list-edit.component.scss',
})
export class TrustListEditComponent implements OnInit, PageWithUnsavedChanges {
  /** Only keys:manage creates key chains, so only it gets the links to create a missing one. */
  get canCreateKeyChains(): boolean {
    return this.injector.get(JwtService).hasRole(KEY_ADMIN_ROLE);
  }

  trustListId?: string | null;
  trustList?: TrustList;
  form!: FormGroup;
  /** While the trust list to edit is requested; the form waits for it. */
  loading = false;
  /** Set when the trust list to edit could not be loaded, so no empty form is shown. */
  loadError = '';
  /** While a save runs, so a second click does not send it again. */
  saving = false;
  /** Entities with a field the backend rejected; their panels open and stay open. */
  readonly rejectedEntities = new Set<AbstractControl>();

  /** Available key chains for selection */
  availableKeyChains: KeyChainResponseDto[] = [];
  /** Key chains filtered by usage type */
  attestationKeyChains: KeyChainResponseDto[] = [];
  statusListKeyChains: KeyChainResponseDto[] = [];
  trustListKeyChains: KeyChainResponseDto[] = [];
  /**
   * The option groups of the Revocation Key Chain select. The backend accepts a status list key
   * chain there, or a credential signing one, which signs the status lists that are pinned to it,
   * and all of them when the tenant has no status list key chain. Status list key chains come
   * first, so the usual choice stays the first one.
   */
  revocationGroups: { label: string; keyChains: KeyChainResponseDto[] }[] = [];
  /** The key chains of `revocationGroups`, in their order. */
  private revocationKeyChains: KeyChainResponseDto[] = [];
  /** While the key chains are requested, so a second Retry does not send it again. */
  loadingKeyChains = false;
  /** Set when the key chains could not be loaded; the key chain selects say so and offer a retry. */
  keyChainsLoadError = '';
  /** Set once the key chains have loaded, so an empty list means the tenant has none of its kind. */
  private keyChainsLoaded = false;
  /** The usages of the signing key chain select, and of an internal entity's key chain selects. */
  readonly signingKeyChainUsages: readonly TrustListKeyChainUsage[] = ['trustList'];
  readonly entityKeyChainUsages: readonly TrustListKeyChainUsage[] = ['attestation', 'statusList'];
  /**
   * Query parameters of the create links per usage: the key wizard preselects the usage and, once
   * the key chain exists, says to return to this tab instead of leaving it.
   */
  private readonly keyChainLinkParams: Readonly<Record<TrustListKeyChainUsage, Params>> = {
    attestation: fromFormQueryParams({ usage: 'attestation' }),
    statusList: fromFormQueryParams({ usage: 'statusList' }),
    trustList: fromFormQueryParams({ usage: 'trustList' }),
  };

  /**
   * Whether the key chain lists say what the tenant has: they loaded, and the last load did not
   * fail. After a failed reload the lists are stale, so nothing is said about missing key chains.
   */
  private get keyChainsKnown(): boolean {
    return this.keyChainsLoaded && !this.keyChainsLoadError;
  }
  /** The key chain selects whose create link the user followed; their key chains reload on return. */
  private creatingKeyChainFor?: HTMLElement;

  // Where focus goes when the entity holding it is removed, in the order of the entities.
  @ViewChildren('entityHeader', { read: ElementRef })
  private readonly entityHeaders?: QueryList<ElementRef<HTMLElement>>;
  @ViewChild('addEntityButton', { read: ElementRef })
  private readonly addEntityButton?: ElementRef<HTMLElement>;
  @ViewChildren(MatExpansionPanel) private readonly entityPanels?: QueryList<MatExpansionPanel>;
  @ViewChild('trustListForm', { read: ElementRef })
  private readonly formElement?: ElementRef<HTMLFormElement>;
  @ViewChild(FormGroupDirective) private readonly formDirective?: FormGroupDirective;
  @ViewChild('pageHeading') private readonly pageHeading?: ElementRef<HTMLElement>;

  constructor(
    private readonly route: ActivatedRoute,
    private readonly router: Router,
    private readonly snackBar: MatSnackBar,
    private readonly injector: Injector,
    private readonly errorStateMatcher: ErrorStateMatcher
  ) {}

  ngOnInit() {
    this.trustListId = this.route.snapshot.paramMap.get('id');

    this.form = new FormGroup({
      id: new FormControl('', { validators: [Validators.required] }),
      description: new FormControl(''),
      keyChainId: new FormControl('', {
        validators: (control) => this.signingKeyChainError(control),
      }),
      profile: new FormControl<TrustListProfile>('eaa-providers', { nonNullable: true }),
      scheme: new FormGroup({
        name: new FormControl('', { nonNullable: true, validators: Validators.required }),
        operatorName: new FormControl('', { nonNullable: true }),
        operatorAddress: new FormGroup({
          streetAddress: new FormControl('', {
            nonNullable: true,
            validators: Validators.required,
          }),
          locality: new FormControl('', { nonNullable: true }),
          postalCode: new FormControl('', { nonNullable: true }),
          country: new FormControl('', {
            nonNullable: true,
            validators: [Validators.required, trustListCountry],
          }),
          contactUri: new FormControl('', { nonNullable: true, validators: emailValidators }),
          website: new FormControl('', { nonNullable: true, validators: websiteValidators }),
          phone: new FormControl('', { nonNullable: true, validators: phoneValidators }),
        }),
        informationUri: new FormControl('', {
          nonNullable: true,
          validators: [Validators.required, absoluteUri],
        }),
        previousVersionsUri: new FormControl('', {
          nonNullable: true,
          validators: absoluteUri,
        }),
        policyKind: new FormControl<'policyUri' | 'legalNotice'>('policyUri', {
          nonNullable: true,
        }),
        // The kind not selected is disabled, so it neither blocks Save nor is sent.
        policyUri: new FormControl('', {
          nonNullable: true,
          validators: [Validators.required, absoluteUri],
        }),
        legalNotice: new FormControl(
          { value: '', disabled: true },
          { nonNullable: true, validators: Validators.required }
        ),
      }),
      identifiers: new FormGroup(
        Object.fromEntries(
          TRUST_LIST_IDENTIFIER_KEYS.map((key) => [
            key,
            new FormControl('', { nonNullable: true, validators: absoluteUri }),
          ])
        )
      ),
      entities: new FormArray([]),
    });
    // Fields of another profile or policy kind are disabled, so hidden fields never block Save.
    this.form.get('profile')!.valueChanges.subscribe(() => {
      this.syncProfileControls();
      void this.loadWalletReference();
    });
    this.form.get('scheme.policyKind')!.valueChanges.subscribe(() => this.syncPolicyControls());
    this.syncProfileControls();

    void this.loadKeyChains();

    if (this.trustListId) {
      void this.load();
    }
  }

  get entitiesArray(): FormArray {
    return this.form.get('entities') as FormArray;
  }

  readonly profileOptions = TRUST_LIST_PROFILE_OPTIONS;
  readonly identifierFields = IDENTIFIER_FIELDS;

  /** The profile the form has selected. */
  get profile(): TrustListProfile {
    return this.form?.get('profile')?.value ?? 'eaa-providers';
  }

  /** Whether the selected profile follows an ETSI annex, whose entities need more fields. */
  get etsiProfile(): boolean {
    return this.profile !== 'eaa-providers';
  }

  /** The hint under the profile select. */
  get profileHint(): string {
    return this.profileOptions.find((option) => option.value === this.profile)?.hint ?? '';
  }

  /** Enables the policy field of the selected kind and disables the other one. */
  private syncPolicyControls(): void {
    const kind = this.form.get('scheme.policyKind')?.value ?? 'policyUri';
    for (const name of ['policyUri', 'legalNotice'] as const) {
      const control = this.form.get(`scheme.${name}`);
      if (name === kind) control?.enable({ emitEvent: false });
      else control?.disable({ emitEvent: false });
    }
  }

  /**
   * Enables what the selected profile publishes and disables the rest: the identifiers of an
   * eaa-providers list and the wallet solutions of a wallet providers list. The fields every
   * profile shows but only PID and wallet lists require are checked again.
   */
  private syncProfileControls(): void {
    const identifiers = this.form.get('identifiers');
    if (this.profile === 'eaa-providers') identifiers?.enable({ emitEvent: false });
    else identifiers?.disable({ emitEvent: false });
    for (const entity of this.entitiesArray.controls) this.syncEntityControls(entity);
  }

  private syncEntityControls(entity: AbstractControl): void {
    for (const name of ['walletSolutionName', 'walletSolutionUniqueIdentifier']) {
      const control = entity.get(name);
      if (this.profile === 'wallet-providers') control?.enable({ emitEvent: false });
      else control?.disable({ emitEvent: false });
    }
    const state = entity.get('infoMemberState');
    if (this.etsiProfile) state?.enable({ emitEvent: false });
    else state?.disable({ emitEvent: false });
    for (const name of TrustListEditComponent.ETSI_FIELDS) {
      entity.get(name)?.updateValueAndValidity({ emitEvent: false });
    }
  }

  /** Required while the list has `profiles`. */
  private requiredFor(profiles: readonly TrustListProfile[]) {
    return (control: AbstractControl): ValidationErrors | null =>
      profiles.includes(this.profile) && !control.value ? { required: true } : null;
  }

  /** The validator of the fields every profile shows but only PID and wallet lists require. */
  private readonly etsiRequired = this.requiredFor(['pid-providers', 'wallet-providers']);

  /** The entity controls that PID and wallet providers lists require (Tables D.2 and E.2). */
  private static readonly ETSI_FIELDS = [
    'infoCountry',
    'infoPhone',
    'infoStreetAddress',
    'infoUri',
  ] as const;

  /** The entity controls a list stored by 10.x may lack, whose fields its form marks. */
  private static readonly PROFILE_FIELDS = [
    ...TrustListEditComponent.ETSI_FIELDS,
    'walletSolutionName',
    'walletSolutionUniqueIdentifier',
    'infoMemberState',
  ] as const;

  /** The controls of an entity's wallet solution and profile-dependent info fields. */
  private profileControls(
    entity: {
      walletSolution?: { name?: string; uniqueIdentifier?: string };
      info?: {
        country?: string;
        uri?: string;
        streetAddress?: string;
        tradeName?: string;
        memberState?: string;
      };
    } = {}
  ) {
    // Disabled outside wallet providers lists (syncEntityControls).
    const wallet = this.profile === 'wallet-providers';
    return {
      walletSolutionName: new FormControl(
        { value: entity.walletSolution?.name || '', disabled: !wallet },
        { nonNullable: true, validators: Validators.required }
      ),
      walletSolutionUniqueIdentifier: new FormControl(
        { value: entity.walletSolution?.uniqueIdentifier || '', disabled: !wallet },
        { nonNullable: true, validators: [Validators.required, absoluteUri] }
      ),
      infoUri: new FormControl(entity.info?.uri || '', {
        nonNullable: true,
        validators: [absoluteUri, (control: AbstractControl) => this.etsiRequired(control)],
      }),
      infoCountry: new FormControl(entity.info?.country || '', {
        nonNullable: true,
        validators: [trustListCountry, (control: AbstractControl) => this.etsiRequired(control)],
      }),
      // Disabled outside PID and wallet providers lists (syncEntityControls).
      infoMemberState: new FormControl(
        { value: entity.info?.memberState || '', disabled: !this.etsiProfile },
        { nonNullable: true, validators: [Validators.required, memberState] }
      ),
      infoStreetAddress: new FormControl(entity.info?.streetAddress || '', {
        nonNullable: true,
        validators: (control: AbstractControl) => this.etsiRequired(control),
      }),
      infoTradeName: new FormControl(entity.info?.tradeName || '', { nonNullable: true }),
    };
  }

  /** The electronic address controls, with the phone required on PID and wallet lists. */
  private addressControls(address?: { contactUri?: string; website?: string; phone?: string }) {
    const controls = electronicAddressControls(address);
    controls.infoPhone.addValidators(this.etsiRequired);
    controls.infoPhone.updateValueAndValidity();
    return controls;
  }

  /** What the stored list lacks for this release (`upgradeIssues`), as the page lists it. */
  get upgradeIssues(): { path: string; code: string; message: string }[] {
    return this.trustList?.upgradeIssues ?? [];
  }

  /**
   * The upgrade issues grouped as the form shows them: the scheme section, each entity by its
   * header label, the list as a whole; entity fields by their form label.
   */
  get upgradeGroups(): { label: string; items: string[] }[] {
    const groups = new Map<string, string[]>();
    const add = (label: string, item: string) =>
      groups.set(label, [...(groups.get(label) ?? []), item]);
    for (const issue of this.upgradeIssues) {
      const entity = /^entities\.(\d+)\.(.+)$/.exec(issue.path);
      const index = entity ? Number(entity[1]) : -1;
      if (entity && index < this.entitiesArray.length) {
        const field = UPGRADE_FIELD_LABELS[entity[2]];
        add(this.entityLabel(index), field ? `Add ${field}.` : issue.message);
      } else if (issue.path === 'scheme' || issue.path.startsWith('scheme.')) {
        add('Scheme Information', issue.message);
      } else {
        add('Trust list', issue.message);
      }
    }
    return [...groups].map(([label, items]) => ({ label, items }));
  }

  /** Whether the stored list mixed wallet and attestation providers in 10.x. */
  get storedMixed(): boolean {
    return this.upgradeIssues.some((issue) => issue.code === 'TRUST_LIST_PROFILE_MIXED');
  }

  /** The entities of a mixed 10.x list that were wallet providers, by their form group. */
  readonly legacyWalletProviders = new WeakSet<AbstractControl>();

  @ViewChild('saveButton', { read: ElementRef })
  private readonly saveButton?: ElementRef<HTMLElement>;

  /**
   * What the backend said when it refused the last save because the issuance configuration
   * checks wallet attestations against this list (`TRUST_LIST_PROFILE_IN_USE`). Kept under
   * Profile, since the reason outlasts the snackbar; Save stays available, for when the
   * reference was removed meanwhile.
   */
  private profileRefusal = '';

  /**
   * How the form's lookup of the issuance configuration ended; undefined before one ended. It
   * runs once the selected profile would take the wallet providers from the list.
   */
  private walletReferenceLookup?: IssuanceConfigLookup;

  /** Whether the issuance configuration, as read, checks wallet attestations against this list. */
  private walletAttestationReference = false;

  /** Whether the last lookup failed, so that the form does not know. */
  private walletReferenceFailed = false;

  /** Whether the form read that the issuance configuration references the list it changes. */
  private get walletReferenceKnown(): boolean {
    return this.takesWalletProviders && this.walletAttestationReference;
  }

  /**
   * Whether the warning under Profile links to where the issuance configuration lists this
   * list: the form read the reference or the backend refused the last save for it, and the
   * caller removes it there before the save passes.
   */
  get walletReferenceToRemove(): boolean {
    return this.walletReferenceKnown || (this.takesWalletProviders && !!this.profileRefusal);
  }

  /** Whether the stored list publishes wallet providers, by its profile or its 10.x entities. */
  private get storedWalletProviders(): boolean {
    return (
      this.trustList?.profile === 'wallet-providers' ||
      (this.trustList?.entityConfig ?? []).some(
        (entity) => (entity as { providerType?: string }).providerType === 'wallet-provider'
      )
    );
  }

  /**
   * In edit mode, what saving with another profile than the stored one changes: the list type and
   * service types, wallet solutions removed, and a refusal while the issuance configuration checks
   * wallet attestations against the list. '' while the profile is the stored one, unless the
   * list is a mixed one of 10.x.
   */
  get profileChangeWarning(): string {
    if (!this.isEditMode || !this.trustList) return '';
    const stored = this.trustList.profile ?? 'eaa-providers';
    const label = (value: string) =>
      this.profileOptions.find((option) => option.value === value)?.label ?? value;
    const parts: string[] = [];
    if (stored !== this.profile) {
      parts.push(
        `Published as ${label(stored)} so far: saving changes its list type and service types, so tell the wallets and verifiers that use it.`
      );
      if (stored === 'wallet-providers') {
        parts.push('The wallet solutions of the entities are removed.');
      }
    }
    if (this.onlyLegacyWalletProviders && this.profile !== 'wallet-providers') {
      parts.push(
        'Every remaining entity was a wallet provider in 10.x: choose Wallet providers to keep publishing them as such.'
      );
    }
    if (this.takesWalletProviders) {
      if (this.profileRefusal) {
        parts.push(`The last save was refused: ${this.profileRefusal}`);
      } else if (this.walletAttestationReference) {
        parts.push(WALLET_REFERENCE_REFUSES);
      } else if (this.walletReferenceFailed || this.issuanceConfigNotRead) {
        // The form does not know, so it says what the backend would do.
        parts.push(
          'If the issuance configuration checks wallet and key attestations against this list, saving it without Wallet providers is refused until the issuance configuration no longer references the list.'
        );
      }
    }
    return parts.join(' ');
  }

  /**
   * Whether saving takes the wallet providers from a list that publishes them, also as a mixed
   * 10.x list. The backend refuses that with a 409 while the issuance configuration checks
   * wallet attestations against the list. Only a caller with `issuance:manage` gets that far:
   * without the role, the reference keeps any change from saving ({@link saveBlockedByOtherSide}).
   */
  private get takesWalletProviders(): boolean {
    return this.isEditMode && this.storedWalletProviders && this.profile !== 'wallet-providers';
  }

  /**
   * Whether the warning under Profile says where to look for that reference: the caller manages
   * the issuance configuration and the form could not find out whether one is stored, so it did
   * not read it. Once the backend has refused a save, the template says where to remove the
   * reference instead.
   */
  get issuanceConfigNotRead(): boolean {
    return this.takesWalletProviders && this.walletReferenceLookup === 'not-read';
  }

  /**
   * Looks up once whether the issuance configuration checks wallet attestations against this
   * list, when the selected profile would take its wallet providers; only for a caller with
   * `issuance:manage`, since the reference keeps any other caller from saving at all. The
   * warning under Profile then says so before the save, and Save looks again
   * ({@link blockedByWalletReference}). After a lookup that fails the form does not know: the
   * warning says what the backend would do, the next profile change looks again, and a save
   * goes to the backend.
   */
  private async loadWalletReference(): Promise<void> {
    const list = this.trustList;
    if (
      !list ||
      !this.takesWalletProviders ||
      this.walletReferenceLookedUp ||
      !this.injector.get(JwtService).hasRole(SIDE_MANAGE_ROLE.issuance)
    ) {
      return;
    }
    this.walletReferenceLookedUp = true;
    try {
      const { lookup, references } = await lookUpIssuanceConfigReference(
        this.injector.get(IssuanceConfigService),
        list
      );
      this.walletReferenceLookup = lookup;
      this.walletAttestationReference = references;
      this.walletReferenceFailed = false;
    } catch {
      this.walletReferenceLookup = undefined;
      this.walletAttestationReference = false;
      this.walletReferenceFailed = true;
      this.walletReferenceLookedUp = false;
    }
  }

  /**
   * Says, and returns true, when the issuance configuration still checks wallet attestations
   * against the list that the save would take the wallet providers from. The caller may have
   * removed the reference in another tab since the form looked, so the form looks again before
   * it refuses; Save is busy meanwhile. When it does not know, the backend decides.
   */
  private async blockedByWalletReference(): Promise<boolean> {
    if (!this.walletReferenceKnown) return false;
    this.walletReferenceLookedUp = false;
    this.saving = true;
    try {
      await this.loadWalletReference();
    } finally {
      this.saving = false;
    }
    if (!this.walletReferenceKnown) return false;
    openErrorSnackBar(this.snackBar, WALLET_REFERENCE_REFUSES);
    return true;
  }

  /** Whether {@link loadWalletReference} ran or runs. */
  private walletReferenceLookedUp = false;

  /** Whether a mixed 10.x list now holds only entities that were wallet providers. */
  get onlyLegacyWalletProviders(): boolean {
    const entities = this.entitiesArray.controls;
    return (
      this.storedMixed &&
      entities.length > 0 &&
      entities.every((entity) => this.legacyWalletProviders.has(entity))
    );
  }

  /** What the form found referencing the list on the sides the caller reads without managing. */
  private usesSeen: Record<ConfigurationSide, string> = { issuance: '', presentation: '' };

  /** The sentence of a save the backend refused because a side the caller does not manage uses the list. */
  private refusedByOtherSide = '';

  /**
   * Why the backend refuses the save, as far as the caller's read roles show it: a side the
   * caller does not manage references the list. Judged by the caller's roles as they are now,
   * so it goes once the missing role is granted. Save then says so instead of sending.
   */
  get saveBlockedByOtherSide(): string {
    const jwt = this.injector.get(JwtService);
    return trustListOtherSideReason((role) => jwt.hasRole(role), this.usesSeen);
  }

  /**
   * Shown above the form: {@link saveBlockedByOtherSide}, else what the backend said when it
   * refused a save for a reference the form could not see. Save stays available then, for
   * when the role was granted or the reference removed.
   */
  get otherSideNotice(): string {
    return this.saveBlockedByOtherSide || this.refusedByOtherSide;
  }

  /** Why Save is not available right now; '' while it is. */
  get saveTooltip(): string {
    return this.saving ? 'Saving the trust list…' : this.saveBlockedByOtherSide;
  }

  private async loadUsesSeen(): Promise<void> {
    const list = this.trustList;
    if (!list) return;
    this.usesSeen = await trustListUsesSeen(this.injector, list);
  }

  get isEditMode(): boolean {
    return !!this.trustListId;
  }

  private async loadKeyChains(): Promise<void> {
    this.loadingKeyChains = true;
    try {
      const response = await keyChainControllerGetAll({});
      this.availableKeyChains = response.data ?? [];

      // Filter key chains by usage type
      this.attestationKeyChains = this.availableKeyChains.filter(
        (kc) => kc.usageType === 'attestation'
      );
      this.statusListKeyChains = this.availableKeyChains.filter(
        (kc) => kc.usageType === 'statusList'
      );
      this.trustListKeyChains = this.availableKeyChains.filter(
        (kc) => kc.usageType === 'trustList'
      );
      this.revocationGroups = [
        { label: 'Status list key chains', keyChains: this.statusListKeyChains },
        {
          label: this.statusListKeyChains.length
            ? 'Credential signing key chains (for status lists pinned to them)'
            : 'Credential signing key chains',
          keyChains: this.attestationKeyChains,
        },
      ].filter((group) => group.keyChains.length > 0);
      this.revocationKeyChains = this.revocationGroups.flatMap((group) => group.keyChains);
      this.keyChainsLoadError = '';
      this.keyChainsLoaded = true;
    } catch (error) {
      console.error('Failed to load key chains:', error);
      this.keyChainsLoadError = getApiErrorMessage(error, 'Failed to load key chains');
      openErrorSnackBar(this.snackBar, this.keyChainsLoadError);
    } finally {
      this.loadingKeyChains = false;
    }
    this.revalidateSigningKeyChain();
  }

  /**
   * Validates the signing key chain again once the key chains or the stored trust list arrive,
   * since whether saving with it fails depends on both. The select looks filled in even then, so it
   * shows its error at once instead of waiting to be touched. An issue the backend put at the field
   * stays until the field is edited.
   */
  private revalidateSigningKeyChain(): void {
    const signing = this.form.get('keyChainId');
    if (!signing) return;
    const server: unknown = signing.getError('server');
    signing.updateValueAndValidity();
    if (typeof server === 'string') signing.setErrors({ ...signing.errors, server });
    if (signing.invalid) signing.markAsTouched();
  }

  /**
   * Loads the key chains again, keeping what the user entered. When a success removes the Retry or
   * Reload button, focus moves to the first select in `fields`, the key chain selects it was next
   * to; a reload that still finds a usage without key chains keeps the button, and the focus on it.
   */
  async retryKeyChains(fields: HTMLElement): Promise<void> {
    if (this.loadingKeyChains) return;
    await this.loadKeyChains();
    if (!this.keyChainsLoadError) {
      focusAfterRenderIfLost(
        this.injector,
        () => fields.querySelector<HTMLElement>('mat-select') ?? undefined
      );
    }
  }

  /** A create link opened the key chain wizard in a new tab, next to the selects in `fields`. */
  openKeyChainCreation(fields: HTMLElement): void {
    this.creatingKeyChainFor = fields;
  }

  /** After creating a key chain in another tab, the user comes back to this one. */
  @HostListener('window:focus')
  onWindowFocus(): void {
    const fields = this.creatingKeyChainFor;
    if (!fields) return;
    this.creatingKeyChainFor = undefined;
    void this.retryKeyChains(fields);
  }

  /** How an option names a key chain. */
  keyChainLabel(keyChain: KeyChainResponseDto): string {
    return keyChain.description ? `${keyChain.description} (${keyChain.id})` : keyChain.id;
  }

  /** The key chains a select for `usage` offers. */
  private keyChainsOf(usage: TrustListKeyChainUsage): KeyChainResponseDto[] {
    switch (usage) {
      case 'attestation':
        return this.attestationKeyChains;
      case 'statusList':
        return this.revocationKeyChains;
      case 'trustList':
        return this.trustListKeyChains;
    }
  }

  /**
   * The selected key chain when it is not among the options for `usage`, so its select shows the
   * stored ID instead of looking empty. While the key chains are known, its label says why it is
   * not listed: another usage type, or it does not exist. Undefined when it is listed.
   */
  unlistedKeyChain(
    value: unknown,
    usage: TrustListKeyChainUsage
  ): { id: string; label: string } | undefined {
    if (typeof value !== 'string' || !value) return undefined;
    if (this.keyChainsOf(usage).some((keyChain) => keyChain.id === value)) return undefined;
    switch (this.unlistedReason(value, usage)) {
      case 'otherUsage':
        return { id: value, label: `${value} (not a ${KEY_CHAIN_USAGE_NAMES[usage]} key chain)` };
      case 'missing':
        return { id: value, label: `${value} (does not exist)` };
      default:
        // Until the key chains have loaded, or after a failed reload, nothing is known about it.
        return { id: value, label: value };
    }
  }

  /**
   * Why the loaded key chains do not offer `value` for `usage`: it has another usage type, or it
   * does not exist. Undefined when it is offered, empty, or the key chains are not known.
   */
  private unlistedReason(
    value: unknown,
    usage: TrustListKeyChainUsage
  ): 'otherUsage' | 'missing' | undefined {
    if (!this.keyChainsKnown || typeof value !== 'string' || !value) return undefined;
    if (this.keyChainsOf(usage).some((keyChain) => keyChain.id === value)) return undefined;
    return this.availableKeyChains.some((keyChain) => keyChain.id === value)
      ? 'otherUsage'
      : 'missing';
  }

  /**
   * What saving does with a key chain that an entity's select for `usage` holds but does not offer;
   * '' otherwise. The signing key chain select has {@link signingKeyChainProblem}.
   */
  private unlistedKeyChainWarning(
    value: unknown,
    usage: Exclude<TrustListKeyChainUsage, 'trustList'>
  ): string {
    switch (this.unlistedReason(value, usage)) {
      case 'missing':
        return missingKeyChainMessage('This key chain');
      case 'otherUsage':
        // An entity's key chain of another usage type is accepted when the stored list already
        // names it there, which is the only way the form holds one, since its selects offer only
        // accepted usage types.
        return `This is not a ${KEY_CHAIN_USAGE_NAMES[usage]} key chain; saving still puts its certificate in the trust list. Choose another.`;
      default:
        return '';
    }
  }

  /**
   * Lists stored before 10.0 load without a website and sometimes with a URL as e-mail address
   * (ETSI TS 119 602 clause 6.5.3.2). Their fields show the error right away and their panels
   * open, so the user sees what to add before saving.
   */
  private showStoredAddressGaps(): void {
    for (const entity of this.entitiesArray.controls) {
      const gaps = ['infoContactUri', 'infoWebsite', 'infoPhone']
        .map((name) => entity.get(name))
        .filter((control) => control?.invalid);
      if (gaps.length === 0) continue;
      for (const control of gaps) control?.markAsTouched();
      this.rejectedEntities.add(entity);
    }
  }

  /**
   * A list stored by an earlier release lacks the scheme information and, on a wallet providers
   * list, the Annex E fields (`upgradeIssues`). Those fields show their error right away and their
   * entity panels open, so the user sees what to add before saving.
   */
  private showUpgradeGaps(): void {
    if (this.upgradeIssues.length === 0) return;
    this.form.get('scheme')?.markAllAsTouched();
    for (const entity of this.entitiesArray.controls) {
      const gaps = TrustListEditComponent.PROFILE_FIELDS.map((name) => entity.get(name)).filter(
        (control) => control?.invalid
      );
      if (gaps.length === 0) continue;
      for (const control of gaps) control?.markAsTouched();
      this.rejectedEntities.add(entity);
    }
  }

  /**
   * Whether an internal entity selects a key chain that is of another usage type or does not
   * exist, as its header says, since its panel may be collapsed.
   */
  entityKeyChainsToCheck(entity: AbstractControl): boolean {
    return (
      this.unlistedReason(entity.get('issuerKeyChainId')?.value, 'attestation') !== undefined ||
      this.unlistedReason(entity.get('revocationKeyChainId')?.value, 'statusList') !== undefined
    );
  }

  /**
   * For the revocation select holding `value`: when a credential signing key chain signs the
   * status lists, as the select offers them too; '' when it holds none or the key chains are not
   * known.
   */
  private credentialSigningRevocationHint(value: unknown): string {
    if (!this.keyChainsKnown || !this.attestationKeyChains.length) return '';
    if (!this.statusListKeyChains.length) {
      return 'No status list key chains, so a credential signing key chain signs the status lists.';
    }
    return this.attestationKeyChains.some((keyChain) => keyChain.id === value)
      ? 'A credential signing key chain signs only the status lists pinned to it; the others are signed by a status list key chain.'
      : '';
  }

  /** Whether the key chains are known and none of them has `usage`. */
  noKeyChains(usage: TrustListKeyChainUsage): boolean {
    return this.keyChainsKnown && this.keyChainsOf(usage).length === 0;
  }

  /** The query parameters of the create link for a select of `usage`, the same object each time. */
  keyChainLinkParamsOf(usage: TrustListKeyChainUsage): Params {
    return this.keyChainLinkParams[usage];
  }

  /** How the create link for a select of `usage` names the key chain it creates. */
  createdKeyChainName(usage: TrustListKeyChainUsage): string {
    return CREATED_KEY_CHAIN_NAMES[usage];
  }

  /**
   * The empty option of the signing key chain select, which leaves `keyChainId` out: a create
   * then signs with a trust list key chain of the tenant, and fails without one; an update keeps
   * the stored key chain.
   */
  get defaultSigningKeyChainLabel(): string {
    return this.isEditMode
      ? 'Keep the current key chain'
      : 'Any trust list key chain of the tenant';
  }

  /**
   * Why saving fails with `value` in the signing key chain select, as far as the loaded key chains
   * tell; '' when it does not, or nothing is known. The key chain that would sign is the selected
   * one or, when the empty option keeps it on edit, the current one. The backend refuses one that
   * is gone or lacks trust list usage, and a create without one while the tenant has no trust list
   * key chain to look up.
   */
  signingKeyChainProblem(value: unknown): string {
    const kept = !value && this.isEditMode;
    // Until the trust list has loaded, nothing is known about the key chain it keeps.
    if (kept && !this.trustList) return '';
    const keyChainId = value || (kept ? this.trustList?.keyChainId : '');
    const reason = this.unlistedReason(keyChainId, 'trustList');
    if (reason === 'missing') {
      return missingKeyChainMessage(kept ? 'The current key chain' : 'This key chain');
    }
    if (reason === 'otherUsage') {
      return `${kept ? 'The current key chain' : 'This'} is not a trust list key chain, so saving fails. Choose another.`;
    }
    return !keyChainId && this.noKeyChains('trustList') ? this.noKeyChainsMessage('trustList') : '';
  }

  /** The signing key chain is invalid while saving with it fails, so the form says why first. */
  private signingKeyChainError(control: AbstractControl): ValidationErrors | null {
    return this.signingKeyChainProblem(control.value) ? { signingKeyChain: true } : null;
  }

  /** Whether key chain selects of `usages` need a retry, or a key chain created first. */
  keyChainActionsNeeded(usages: readonly TrustListKeyChainUsage[]): boolean {
    return this.keyChainsLoadError !== '' || usages.some((usage) => this.noKeyChains(usage));
  }

  /** Why a select for `usage` has no options, and where to create one. */
  private noKeyChainsMessage(usage: TrustListKeyChainUsage): string {
    return `No ${KEY_CHAIN_USAGE_NAMES[usage]} key chains. Create one in Keys.`;
  }

  /**
   * The hint of the key chain select for `usage` holding `value`: `hint`, unless the key chains
   * are loading or failed to load, saving with `value` fails or the select does not offer it, no
   * key chain has that usage, or a credential signing key chain may sign the revocation's status
   * lists.
   */
  keyChainHint(hint: string, value: unknown, usage: TrustListKeyChainUsage): string {
    if (this.loadingKeyChains) return 'Loading key chains…';
    if (this.keyChainsLoadError) return 'Could not load key chains.';
    const warning =
      usage === 'trustList'
        ? this.signingKeyChainProblem(value)
        : this.unlistedKeyChainWarning(value, usage);
    if (warning) return warning;
    if (this.noKeyChains(usage)) return this.noKeyChainsMessage(usage);
    const credentialSigning =
      usage === 'statusList' ? this.credentialSigningRevocationHint(value) : '';
    return credentialSigning || hint;
  }

  /**
   * Under an empty key chain select of `usage` that must not stay empty, which replaces its hint:
   * why it may be empty.
   */
  keyChainRequiredMessage(usage: TrustListKeyChainUsage): string {
    if (this.keyChainsLoadError) return 'The key chains could not be loaded.';
    return this.noKeyChains(usage) ? this.noKeyChainsMessage(usage) : 'Select a key chain.';
  }

  /** Loads the trust list to edit; on failure the form stays hidden behind a retry. */
  async load(): Promise<void> {
    if (!this.trustListId) return;
    const retrying = this.loadError !== '';
    this.loading = true;
    this.loadError = '';
    // The form needs the key chains too; a retry of the page also retries them if they failed.
    if (retrying && this.keyChainsLoadError && !this.loadingKeyChains) void this.loadKeyChains();

    try {
      const response = await trustListControllerGetTrustList({
        path: { id: this.trustListId },
      });

      this.trustList = response.data;
      // A defence: the form shows only after a successful load, so it holds no entities yet;
      // should it ever load twice, the stored entities replace the form's, never add to them.
      this.entitiesArray.clear();

      const scheme = this.trustList.scheme;
      this.form.patchValue({
        id: this.trustList.id || this.trustListId,
        description: this.trustList.description || '',
        keyChainId: this.trustList.keyChainId || '',
        profile: this.trustList.profile || 'eaa-providers',
        ...(scheme
          ? {
              scheme: {
                name: scheme.name ?? '',
                operatorName: scheme.operatorName ?? '',
                operatorAddress: {
                  streetAddress: scheme.operatorAddress?.streetAddress ?? '',
                  locality: scheme.operatorAddress?.locality ?? '',
                  postalCode: scheme.operatorAddress?.postalCode ?? '',
                  country: scheme.operatorAddress?.country ?? '',
                  contactUri: scheme.operatorAddress?.contactUri ?? '',
                  website: scheme.operatorAddress?.website ?? '',
                  phone: scheme.operatorAddress?.phone ?? '',
                },
                informationUri: scheme.informationUri ?? '',
                previousVersionsUri: scheme.previousVersionsUri ?? '',
                policyKind: scheme.legalNotice && !scheme.policyUri ? 'legalNotice' : 'policyUri',
                policyUri: scheme.policyUri ?? '',
                legalNotice: scheme.legalNotice ?? '',
              },
            }
          : {}),
        identifiers: Object.fromEntries(
          TRUST_LIST_IDENTIFIER_KEYS.map((key) => [key, this.trustList?.identifiers?.[key] ?? ''])
        ),
      });

      // Load entities from stored entityConfig if available, otherwise parse from data
      if (this.trustList.entityConfig && Array.isArray(this.trustList.entityConfig)) {
        this.loadEntitiesFromConfig(this.trustList.entityConfig);
      } else if (this.trustList.data) {
        this.loadEntitiesFromData(this.trustList.data);
      }
      this.syncPolicyControls();
      this.syncProfileControls();
      void this.loadWalletReference();
      void this.loadUsesSeen();
      this.showStoredAddressGaps();
      this.showUpgradeGaps();
      this.revalidateSigningKeyChain();
    } catch (error) {
      console.error('Failed to load trust list:', error);
      this.loadError = getApiErrorMessage(error, 'Failed to load trust list');
    } finally {
      this.loading = false;
    }
    // The retry removed the error card with its focused Retry button.
    if (retrying && !this.loadError) {
      focusAfterRenderIfLost(this.injector, () => this.pageHeading?.nativeElement);
    }
  }

  /**
   * Load entities from the stored entityConfig (original input format)
   */
  private loadEntitiesFromConfig(entityConfig: any[]): void {
    for (const entity of entityConfig) {
      if (entity.type === 'internal') {
        const entityGroup = new FormGroup<InternalEntityForm>({
          ...this.profileControls(entity),
          type: new FormControl('internal', { nonNullable: true }),
          issuerKeyChainId: new FormControl(entity.issuerKeyChainId || '', {
            nonNullable: true,
            validators: Validators.required,
          }),
          revocationKeyChainId: new FormControl(entity.revocationKeyChainId || '', {
            nonNullable: true,
            validators: Validators.required,
          }),
          infoName: new FormControl(entity.info?.name || '', {
            nonNullable: true,
            validators: Validators.required,
          }),
          infoLang: new FormControl(entity.info?.lang || 'en', { nonNullable: true }),
          infoLocality: new FormControl(entity.info?.locality || '', { nonNullable: true }),
          infoPostalCode: new FormControl(entity.info?.postalCode || '', { nonNullable: true }),
          ...this.addressControls(entity.info),
        });
        if (entity.providerType === 'wallet-provider') this.legacyWalletProviders.add(entityGroup);
        this.entitiesArray.push(entityGroup);
      } else {
        const entityGroup = new FormGroup<ExternalEntityForm>({
          ...this.profileControls(entity),
          type: new FormControl('external', { nonNullable: true }),
          issuerCertPem: new FormControl(entity.issuerCertPem || '', {
            nonNullable: true,
            validators: Validators.required,
          }),
          revocationCertPem: new FormControl(entity.revocationCertPem || '', {
            nonNullable: true,
            validators: Validators.required,
          }),
          infoName: new FormControl(entity.info?.name || '', {
            nonNullable: true,
            validators: Validators.required,
          }),
          infoLang: new FormControl(entity.info?.lang || 'en', { nonNullable: true }),
          infoLocality: new FormControl(entity.info?.locality || '', { nonNullable: true }),
          infoPostalCode: new FormControl(entity.info?.postalCode || '', { nonNullable: true }),
          ...this.addressControls(entity.info),
        });
        if (entity.providerType === 'wallet-provider') this.legacyWalletProviders.add(entityGroup);
        this.entitiesArray.push(entityGroup);
      }
    }
  }

  /**
   * Parse entities from the trust list data (fallback when entityConfig is not available,
   * as for lists created before EUDIPLO stored it). All entities are loaded as external
   * since we have the PEM data. The list sits under `LoTE` since 9.0, also for older lists
   * once renewed; lists not rewritten since an earlier release lack that wrapper.
   */
  private loadEntitiesFromData(data: any): void {
    const lote = data?.LoTE ?? data;
    if (!Array.isArray(lote?.TrustedEntitiesList)) return;

    for (const entity of lote.TrustedEntitiesList) {
      const info = entity.TrustedEntityInformation;
      const services = entity.TrustedEntityServices || [];

      // Find issuance and revocation services
      const issuanceService = services.find((s: any) =>
        s.ServiceInformation?.ServiceTypeIdentifier?.includes('Issuance')
      );
      const revocationService = services.find((s: any) =>
        s.ServiceInformation?.ServiceTypeIdentifier?.includes('Revocation')
      );

      // Extract PEM certificates from base64
      const issuerCertPem = this.extractPemFromService(issuanceService);
      const revocationCertPem = this.extractPemFromService(revocationService);

      // Extract entity info
      const postalAddress = info?.TEAddress?.TEPostalAddress?.[0];
      const electronicAddress = readElectronicAddress(info?.TEAddress?.TEElectronicAddress);
      const lang = info?.TEName?.[0]?.lang || 'en';

      // Create external entity form with loaded data
      const entityGroup = new FormGroup<ExternalEntityForm>({
        ...this.profileControls({
          info: {
            uri: this.getLocalizedUriValue(info?.TEInformationURI),
            country: postalAddress?.Country || '',
            streetAddress: postalAddress?.StreetAddress || '',
            tradeName: this.getLocalizedValue(info?.TETradeName),
          },
        }),
        type: new FormControl('external', { nonNullable: true }),
        issuerCertPem: new FormControl(issuerCertPem, {
          nonNullable: true,
          validators: Validators.required,
        }),
        revocationCertPem: new FormControl(revocationCertPem, {
          nonNullable: true,
          validators: Validators.required,
        }),
        infoName: new FormControl(this.getLocalizedValue(info?.TEName), {
          nonNullable: true,
          validators: Validators.required,
        }),
        infoLang: new FormControl(lang, { nonNullable: true }),
        infoLocality: new FormControl(postalAddress?.Locality || '', { nonNullable: true }),
        infoPostalCode: new FormControl(postalAddress?.PostalCode || '', { nonNullable: true }),
        ...this.addressControls(electronicAddress),
      });
      this.entitiesArray.push(entityGroup);
    }
  }

  /**
   * Extract PEM certificate from a service's X509Certificates
   */
  private extractPemFromService(service: any): string {
    const certs = service?.ServiceInformation?.ServiceDigitalIdentity?.X509Certificates;
    if (!certs || certs.length === 0) return '';

    const base64Cert = certs[0].val;
    return base64Cert ? certificatePem(base64Cert) : '';
  }

  /**
   * Get first localized value from an array of {lang, value} objects
   */
  private getLocalizedValue(items: { lang: string; value: string }[] | undefined): string {
    return items?.[0]?.value || '';
  }

  /**
   * Get first localized URI value from an array of {lang, uriValue} objects
   */
  private getLocalizedUriValue(items: { lang: string; uriValue: string }[] | undefined): string {
    return items?.[0]?.uriValue || '';
  }

  addInternalEntity(): void {
    const entityGroup = new FormGroup<InternalEntityForm>({
      ...this.profileControls(),
      type: new FormControl('internal', { nonNullable: true }),
      issuerKeyChainId: new FormControl('', { nonNullable: true, validators: Validators.required }),
      revocationKeyChainId: new FormControl('', {
        nonNullable: true,
        validators: Validators.required,
      }),
      infoName: new FormControl('', { nonNullable: true, validators: Validators.required }),
      infoLang: new FormControl('en', { nonNullable: true }),
      infoLocality: new FormControl('', { nonNullable: true }),
      infoPostalCode: new FormControl('', { nonNullable: true }),
      ...this.addressControls(),
    });
    this.entitiesArray.push(entityGroup);
    this.syncEntityControls(entityGroup);
  }

  addExternalEntity(): void {
    const entityGroup = new FormGroup<ExternalEntityForm>({
      ...this.profileControls(),
      type: new FormControl('external', { nonNullable: true }),
      issuerCertPem: new FormControl('', { nonNullable: true, validators: Validators.required }),
      revocationCertPem: new FormControl('', {
        nonNullable: true,
        validators: Validators.required,
      }),
      infoName: new FormControl('', { nonNullable: true, validators: Validators.required }),
      infoLang: new FormControl('en', { nonNullable: true }),
      infoLocality: new FormControl('', { nonNullable: true }),
      infoPostalCode: new FormControl('', { nonNullable: true }),
      ...this.addressControls(),
    });
    this.entitiesArray.push(entityGroup);
    this.syncEntityControls(entityGroup);
  }

  removeEntity(index: number): void {
    this.entitiesArray.removeAt(index);
    // A row button changes the form without marking it dirty.
    this.entitiesArray.markAsDirty();
    focusRowAfterRemoval(
      this.injector,
      () => this.entityHeaders?.map((header) => header.nativeElement),
      index,
      () => this.addEntityButton?.nativeElement
    );
  }

  hasUnsavedChanges(): boolean {
    return this.form.dirty;
  }

  getEntityType(index: number): 'internal' | 'external' {
    return this.entitiesArray.at(index).get('type')?.value;
  }

  getKeyChainDescription(keyChainId: string): string {
    const keyChain = this.availableKeyChains.find((kc) => kc.id === keyChainId);
    return keyChain?.description || keyChainId;
  }

  /** How the header and the messages of the page name the entity at `index`. */
  entityLabel(index: number): string {
    return `${this.getEntityType(index) === 'internal' ? 'Internal' : 'External'} Entity #${index + 1}`;
  }

  /**
   * Says, and returns true, when a side the caller does not manage still references the list.
   * That side may have removed its reference since the form loaded, so the form looks again
   * before it refuses; Save is busy meanwhile.
   */
  private async blockedByOtherSide(): Promise<boolean> {
    if (!this.saveBlockedByOtherSide) return false;
    this.saving = true;
    try {
      await this.loadUsesSeen();
    } finally {
      this.saving = false;
    }
    const reason = this.saveBlockedByOtherSide;
    if (reason) openErrorSnackBar(this.snackBar, reason);
    return !!reason;
  }

  async onSubmit(): Promise<void> {
    if (this.saving) return;
    // What no field can fix comes first, as the tooltip of Save says it.
    if (this.saveBlockedByOtherSide && (await this.blockedByOtherSide())) return;
    if (this.form.invalid || this.entitiesArray.length === 0) {
      this.showWhatBlocksSaving();
      return;
    }
    // No question about a save that the backend refuses.
    if (this.walletReferenceKnown && (await this.blockedByWalletReference())) return;
    const question = this.saveConfirmation();
    if (question && !confirm(question)) {
      // The dialog can end with focus nowhere.
      focusAfterRenderIfLost(this.injector, () => this.saveButton?.nativeElement);
      return;
    }

    // Disabled controls, those of another profile or policy kind, are not in `value`.
    const formValue = this.form.value;
    const body = trustListBody(formValue);

    this.saving = true;
    // It describes the last save, so it goes when another one starts.
    this.profileRefusal = '';
    try {
      const saved = this.trustListId
        ? await trustListControllerUpdateTrustList({ path: { id: this.trustListId }, body })
        : await trustListControllerCreateTrustList({ body });

      this.form.markAsPristine();
      const done = this.trustListId
        ? 'Trust list updated successfully'
        : 'Trust list created successfully';
      // Clause 6.8.0 findings do not block the save; the user reads them before moving on.
      this.showSaved(done, saved.data?.warnings ?? []);

      // The saved list's page, as federation trust anchors open theirs
      this.router.navigate(['/trust-list', this.trustListId ?? formValue.id]);
    } catch (error) {
      console.error('Failed to save trust list:', error);
      const failed = 'Failed to save trust list';
      // A side the caller does not manage references the list and the form did not see it,
      // for want of a read role: it says so from now on, also when a later save fails for
      // another reason. Not for a new list, whose ID can change.
      if (this.trustListId) {
        this.refusedByOtherSide = referencedByOtherSide(error) ?? this.refusedByOtherSide;
      }
      // The issuance configuration checks wallet attestations against the list, which the form
      // did not read or which changed since: Profile says so until the next save.
      this.profileRefusal = refusalSentence(error, TRUST_LIST_PROFILE_IN_USE, PROFILE_IN_USE);
      openErrorSnackBar(
        this.snackBar,
        showIssuesAtFields(this.form, error, failed, trustListControlPath)
      );
      for (const entity of this.entitiesArray.controls as FormGroup[]) {
        if (Object.values(entity.controls).some((control) => control.hasError('server'))) {
          this.rejectedEntities.add(entity);
        }
      }
    } finally {
      this.saving = false;
    }
  }

  /**
   * What the user confirms before a save that changes what the list publishes: another profile
   * than the stored one, or a mixed 10.x list that still holds both kinds under one profile. ''
   * when nothing needs confirming.
   */
  private saveConfirmation(): string {
    if (!this.isEditMode || !this.trustList) return '';
    const label = (value: string) =>
      this.profileOptions.find((option) => option.value === value)?.label ?? value;
    const questions: string[] = [];
    const stored = this.trustList.profile ?? 'eaa-providers';
    if (stored !== this.profile) {
      questions.push(
        `The list is published as ${label(stored)}. Saving publishes it as ${label(this.profile)}, with other list and service types${stored === 'wallet-providers' ? ' and without wallet solutions' : ''}.`
      );
    }
    const entities = this.entitiesArray.controls;
    const wallets = entities.filter((entity) => this.legacyWalletProviders.has(entity)).length;
    if (this.storedMixed && wallets > 0 && wallets < entities.length) {
      questions.push(
        `This list mixed wallet providers and attestation providers in 10.x. Saving publishes all its entities as ${label(this.profile)}; remove the ones that belong in another list first.`
      );
    }
    return questions.length ? `${questions.join(' ')} Save the trust list?` : '';
  }

  /** Message under a field of the scheme operator's electronic address. */
  schemeAddressError(control: 'contactUri' | 'website' | 'phone'): string {
    const path = `scheme.operatorAddress.${control}`;
    const errors = this.form.get(path)?.errors ?? {};
    const messages: Partial<Record<string, string>> =
      ELECTRONIC_ADDRESS_MESSAGES[control === 'contactUri' ? 'email' : control];
    const failed = ['required', 'pattern', 'serializedUrl'].find((key) => errors[key]);
    return this.fieldError(path, (failed && messages[failed]) || '');
  }

  /** Message under a URI field: the backend's issue, else why the local check failed. */
  uriError(path: string, requiredMessage = ''): string {
    const errors = this.form.get(path)?.errors ?? {};
    if (errors['required']) return this.fieldError(path, requiredMessage);
    return this.fieldError(
      path,
      errors['uri']
        ? 'Enter an absolute URI as a browser shows it, for example https://example.com/policy.'
        : ''
    );
  }

  /** Says the list was saved, with what the backend noticed but did not refuse. */
  private showSaved(done: string, warnings: string[]): void {
    if (warnings.length === 0) {
      this.snackBar.open(done, 'Close', { duration: 3000 });
      return;
    }
    this.snackBar.open(`${done}. ${warnings.join(' ')}`, 'Close', { duration: 15000 });
  }

  /** Message under the scheme operator's country. */
  schemeCountryError(): string {
    const path = 'scheme.operatorAddress.country';
    const errors = this.form.get(path)?.errors ?? {};
    return this.fieldError(
      path,
      firstErrorMessage(errors, {
        required: 'Enter the country of the scheme operator, for example DE.',
        country: COUNTRY_MESSAGE,
      })
    );
  }

  /** Message under an entity's country. */
  entityCountryError(index: number): string {
    const path = `entities.${index}.infoCountry`;
    const errors = this.form.get(path)?.errors ?? {};
    if (errors['country']) return this.fieldError(path, COUNTRY_MESSAGE);
    return this.profileFieldError(
      index,
      'infoCountry',
      'Enter the country of the postal address, for example DE.'
    );
  }

  /** Message under an entity's Member State. */
  memberStateError(index: number): string {
    const path = `entities.${index}.infoMemberState`;
    const errors = this.form.get(path)?.errors ?? {};
    return this.fieldError(
      path,
      firstErrorMessage(errors, {
        required: 'Choose the EU Member State responsible for the provider.',
        memberState: TRUST_LIST_MEMBER_STATE_MESSAGE,
      })
    );
  }

  readonly memberStates = TRUST_LIST_MEMBER_STATES;

  /** Message under an entity field the profile of the list needs. */
  profileFieldError(index: number, control: string, message: string): string {
    const path = `entities.${index}.${control}`;
    return this.form.get(path)?.hasError('required')
      ? this.fieldError(path, message)
      : this.uriError(path);
  }

  /** Message under an electronic address field: the backend's issue, else the failed validator's. */
  electronicAddressError(
    index: number,
    control: 'infoContactUri' | 'infoWebsite' | 'infoPhone'
  ): string {
    const path = `entities.${index}.${control}`;
    const errors = this.form.get(path)?.errors ?? {};
    const messages: Partial<Record<string, string>> =
      ELECTRONIC_ADDRESS_MESSAGES[ELECTRONIC_ADDRESS_FIELDS[control]];
    const failed = ['required', 'pattern', 'serializedUrl'].find((key) => errors[key]);
    const required =
      control === 'infoPhone' && failed === 'required'
        ? 'Enter a telephone number; PID and wallet providers lists require one.'
        : '';
    return this.fieldError(path, required || (failed && messages[failed]) || '');
  }

  /**
   * Save stays usable while the form is incomplete, so a click on it says what is missing: it
   * marks every field, names the sections with errors, opens the first entity with one (the
   * accordion shows one entity at a time, so it may be collapsed) and moves focus to the first
   * field with an error, or to Add Internal Entity when no entity is listed.
   */
  private showWhatBlocksSaving(): void {
    this.form.markAllAsTouched();
    const entities = this.entitiesArray.controls;
    const sections = sectionsWithErrors([
      {
        name: 'Basic Information',
        controls: Object.entries(this.form.controls)
          .filter(([name]) => !['entities', 'scheme', 'identifiers'].includes(name))
          .map(([, control]) => control),
      },
      { name: 'Scheme Information', controls: [this.form.get('scheme')!] },
      { name: 'Identifiers', controls: [this.form.get('identifiers')!] },
      ...entities.map((entity, index) => ({ name: this.entityLabel(index), controls: [entity] })),
    ]);
    const problems: string[] = [];
    if (sections.length) problems.push(fieldsToFixMessage(sections));
    if (entities.length === 0) problems.push('Add at least one trusted entity.');
    openErrorSnackBar(this.snackBar, problems.join(' '));

    const firstInvalidEntity = entities.findIndex((entity) => entity.invalid);
    const panel = firstInvalidEntity >= 0 ? this.entityPanels?.get(firstInvalidEntity) : undefined;
    panel?.open();
    focusFieldToFix(this.injector, () => this.formElement?.nativeElement, {
      panel,
      fallback: () => this.addEntityButton?.nativeElement,
    });
  }

  /** Whether a field shows its error, by the same rule as the Material form fields. */
  private showsError(control: AbstractControl | null | undefined): boolean {
    return this.errorStateMatcher.isErrorState(control ?? null, this.formDirective ?? null);
  }

  /** Whether one of the entity's fields shows an error, which its header says while it is collapsed. */
  entityShowsErrors(entity: AbstractControl): boolean {
    return Object.values((entity as FormGroup).controls).some((control) =>
      this.showsError(control)
    );
  }

  /** Message under a field: the backend's issue, else the local validator's message. */
  fieldError(path: string, localMessage = ''): string {
    return fieldErrorMessage(this.form.get(path), localMessage);
  }
}

/** Under a key chain select whose key chain, named by `subject`, no longer exists. */
function missingKeyChainMessage(subject: string): string {
  return `${subject} does not exist, so saving fails. Choose another.`;
}

/**
 * The form control for a request path: the form flattens an entity's `info`
 * into `info*` fields and does not show an entity's `type`.
 */
function trustListControlPath(path: string): string | null {
  if (/^entities\.\d+\.type$/.test(path)) return null;
  const walletSolution = /^(entities\.\d+\.)walletSolution\.(name|uniqueIdentifier)$/.exec(path);
  if (walletSolution) {
    return `${walletSolution[1]}walletSolution${walletSolution[2] === 'name' ? 'Name' : 'UniqueIdentifier'}`;
  }
  if (/^entities\.\d+\.walletSolution$/.test(path)) {
    return path.replace(/walletSolution$/, 'walletSolutionName');
  }
  if (path === 'scheme.legalNotice' || path === 'scheme.policyUri') return path;
  return path.replace(
    /^(entities\.\d+\.)info\.(\w)(\w*)$/,
    (_, entity: string, first: string, rest: string) => `${entity}info${first.toUpperCase()}${rest}`
  );
}

/** The message of the first error in `messages` that `errors` has, '' for none. */
function firstErrorMessage(
  errors: ValidationErrors,
  messages: Readonly<Record<string, string>>
): string {
  return Object.entries(messages).find(([key]) => errors[key])?.[1] ?? '';
}

/** The API body of an entity of the form; only a wallet providers entity has a wallet solution. */
function entityBody(entity: any, profile: TrustListProfile) {
  const info = {
    name: entity.infoName,
    lang: entity.infoLang || undefined,
    uri: entity.infoUri || undefined,
    country: entity.infoCountry || undefined,
    locality: entity.infoLocality || undefined,
    postalCode: entity.infoPostalCode || undefined,
    streetAddress: entity.infoStreetAddress || undefined,
    tradeName: entity.infoTradeName || undefined,
    memberState: entity.infoMemberState || undefined,
    contactUri: entity.infoContactUri,
    website: entity.infoWebsite,
    phone: entity.infoPhone || undefined,
  };
  const walletSolution =
    profile === 'wallet-providers'
      ? {
          walletSolution: {
            name: entity.walletSolutionName,
            uniqueIdentifier: entity.walletSolutionUniqueIdentifier,
          },
        }
      : {};
  const certificates =
    entity.type === 'internal'
      ? {
          issuerKeyChainId: entity.issuerKeyChainId,
          revocationKeyChainId: entity.revocationKeyChainId,
        }
      : { issuerCertPem: entity.issuerCertPem, revocationCertPem: entity.revocationCertPem };
  return { type: entity.type, ...certificates, info, ...walletSolution };
}

/** The scheme information of the form as the API takes it. */
function schemeBody(scheme: any) {
  const address = scheme.operatorAddress;
  return {
    name: scheme.name,
    operatorName: scheme.operatorName || undefined,
    operatorAddress: {
      streetAddress: address.streetAddress,
      locality: address.locality || undefined,
      postalCode: address.postalCode || undefined,
      country: address.country,
      contactUri: address.contactUri,
      website: address.website,
      phone: address.phone || undefined,
    },
    informationUri: scheme.informationUri,
    previousVersionsUri: scheme.previousVersionsUri || undefined,
    ...(scheme.policyKind === 'legalNotice'
      ? { legalNotice: scheme.legalNotice }
      : { policyUri: scheme.policyUri }),
  };
}

/** The create or update body of the form's value. */
function trustListBody(formValue: any) {
  // Only an eaa-providers list replaces identifiers; empty fields keep the defaults.
  const identifiers =
    formValue.profile === 'eaa-providers'
      ? Object.fromEntries(
          Object.entries((formValue.identifiers ?? {}) as Record<string, string>).filter(
            ([, value]) => value
          )
        )
      : {};
  return {
    id: formValue.id,
    description: formValue.description || undefined,
    keyChainId: formValue.keyChainId || undefined,
    profile: formValue.profile,
    scheme: schemeBody(formValue.scheme),
    identifiers: Object.keys(identifiers).length ? identifiers : undefined,
    entities: formValue.entities.map((entity: any) => entityBody(entity, formValue.profile)),
  };
}

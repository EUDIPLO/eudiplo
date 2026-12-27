import { inject, Injectable } from '@angular/core';
import type { PresentationConfig } from '@eudiplo/sdk-core';
import {
  type IssuanceConfigLookup,
  IssuanceConfigService,
} from '../issuance/issuance-config/issuance-config.service';
import { PresentationManagementService } from '../presentation/presentation-config/presentation-management.service';
import { otherSideReason, otherSideUsesSeen } from '../common/other-side';
import {
  type ConfigurationSide,
  SHARED_WRITE_ROLES,
  SIDE_MANAGE_ROLE,
} from '../services/resource-roles';
import { JwtService } from '../services/jwt.service';
import { refusalSentence } from '../utils/error-message';
import {
  issuanceConfigNamesTrustAnchor,
  presentationConfigNamesTrustAnchor,
} from './federation-trust-anchor-reference';

/**
 * `errorCode` of the 409 that refuses a delete or an entity ID change while configurations
 * name the trust anchor.
 */
const FEDERATION_TRUST_ANCHOR_IN_USE = 'FEDERATION_TRUST_ANCHOR_IN_USE';

/** What a page knows about the configurations of one kind that name the trust anchor. */
export interface References<T> {
  loading: boolean;
  failed: boolean;
  /** The configurations that name it; for the one issuance configuration, a flag. */
  found: T;
}

/**
 * The configurations that name a trust anchor's entity ID, as far as the caller's roles can
 * read them and the page reads them ({@link issuanceConfigLookup}). Provided per page, which shows
 * them or names them before a delete or entity ID change that the backend refuses while they
 * name it.
 */
@Injectable()
export class FederationTrustAnchorReferences {
  private readonly issuanceConfigService = inject(IssuanceConfigService);
  private readonly presentationService = inject(PresentationManagementService);
  private readonly jwtService = inject(JwtService);

  readonly issuance: References<boolean> = { loading: false, failed: false, found: false };
  readonly presentations: References<PresentationConfig[]> = {
    loading: false,
    failed: false,
    found: [],
  };

  /**
   * How the last lookup of the issuance configuration, and so of its trust anchors, ended;
   * undefined before the first one ends and after one that failed. Unless it is `read`,
   * nothing is found in it: a tenant without a stored one (`none-stored`) names no trust
   * anchor, and for the others the pages say why they show no answer.
   */
  issuanceConfigLookup?: IssuanceConfigLookup;

  /**
   * What the backend said when it refused the last delete or entity ID change because
   * configurations name the trust anchor; '' otherwise. The pages keep it on screen, since it
   * names what they did not find, such as an issuance configuration they did not look into.
   */
  refusal = '';

  /**
   * Keeps such a refusal; forgets the last one for any other outcome, and when a delete or
   * save starts.
   */
  keepRefusal(error?: unknown): void {
    this.refusal = refusalSentence(
      error,
      FEDERATION_TRUST_ANCHOR_IN_USE,
      'Configurations still name this trust anchor.'
    );
    const named = (error as { references?: unknown } | undefined)?.references;
    this.refusalNamesIssuanceConfig =
      !!this.refusal &&
      Array.isArray(named) &&
      named.some((reference) => (reference as { kind?: unknown })?.kind === 'IssuanceConfig');
  }

  /** Whether the kept refusal lists the issuance configuration among its references. */
  private refusalNamesIssuanceConfig = false;

  /**
   * True when the last lookup looked into every configuration that can name a trust anchor, so
   * that what it found is the whole answer.
   */
  get complete(): boolean {
    const lookup = this.issuanceConfigLookup;
    return (
      (lookup === 'read' || lookup === 'none-stored') &&
      this.canReadPresentationConfigs &&
      !this.presentations.failed
    );
  }

  /** Presentation configurations need `presentation:read`, as on their own page. */
  get canReadPresentationConfigs(): boolean {
    return this.jwtService.hasRole('presentation:read');
  }

  /** Whether the caller changes trust anchors at all; a reader's Edit is locked. */
  get canChange(): boolean {
    return this.jwtService.hasRole(SHARED_WRITE_ROLES);
  }

  /** True while a lookup runs, so a question about the references would be incomplete. */
  get loading(): boolean {
    return this.issuance.loading || this.presentations.loading;
  }

  async load(entityId: string): Promise<void> {
    await Promise.all([this.loadIssuance(entityId), this.loadPresentations(entityId)]);
  }

  /**
   * Whether the issuance configuration names the trust anchor and the caller manages it, so
   * that the form says where to remove the reference. The page found it, or the backend named
   * it when it refused.
   */
  get issuanceReferenceToRemove(): boolean {
    return (
      (this.issuance.found || this.refusalNamesIssuanceConfig) &&
      this.jwtService.hasRole(SIDE_MANAGE_ROLE.issuance)
    );
  }

  /**
   * The configurations found, as a sentence names them, such as "the issuance configuration
   * and 2 verification configs"; empty when none were found.
   */
  describe(): string {
    const { issuance, presentation } = this.foundBySide();
    return [issuance, presentation].filter(Boolean).join(' and ');
  }

  /** What was found of each side, as a sentence names it; '' for a side with nothing found. */
  private foundBySide(): Record<ConfigurationSide, string> {
    const count = this.presentations.found.length;
    return {
      issuance: this.issuance.found ? 'the issuance configuration' : '',
      presentation: count ? `${count} verification config${count === 1 ? '' : 's'}` : '',
    };
  }

  /**
   * The configurations found, of a side the caller does not manage: the backend then refuses
   * to update the trust anchor, and the pages say so before the user edits. '' when none was
   * found, and for a caller that changes nothing. Configurations the caller cannot read are
   * not found.
   */
  otherSideNotice(): string {
    if (!this.canChange) return '';
    return otherSideReason(
      'This trust anchor',
      otherSideUsesSeen((role) => this.jwtService.hasRole(role), this.foundBySide())
    );
  }

  private async loadIssuance(entityId: string): Promise<void> {
    this.issuance.failed = false;
    this.issuance.loading = true;
    try {
      const { lookup, config } = await this.issuanceConfigService.lookUpStoredConfig();
      this.issuanceConfigLookup = lookup;
      // What an earlier lookup found no longer counts when this one did not read.
      this.issuance.found = issuanceConfigNamesTrustAnchor(config, entityId);
    } catch {
      // What an earlier lookup found may no longer hold.
      this.issuanceConfigLookup = undefined;
      this.issuance.found = false;
      this.issuance.failed = true;
    } finally {
      this.issuance.loading = false;
    }
  }

  private async loadPresentations(entityId: string): Promise<void> {
    if (!this.canReadPresentationConfigs) return;
    this.presentations.loading = true;
    this.presentations.failed = false;
    try {
      const configs = await this.presentationService.loadConfigurations();
      this.presentations.found = configs.filter((config) =>
        presentationConfigNamesTrustAnchor(config, entityId)
      );
    } catch {
      // What an earlier lookup found may no longer hold.
      this.presentations.found = [];
      this.presentations.failed = true;
    } finally {
      this.presentations.loading = false;
    }
  }
}

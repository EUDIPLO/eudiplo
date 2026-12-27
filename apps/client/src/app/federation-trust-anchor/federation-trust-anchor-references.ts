import { inject, Injectable } from '@angular/core';
import type { PresentationConfig } from '@eudiplo/sdk-core';
import {
  type IssuanceConfigReferenceLookup,
  IssuanceConfigService,
} from '../issuance/issuance-config/issuance-config.service';
import { PresentationManagementService } from '../presentation/presentation-config/presentation-management.service';
import { otherSideReason, otherSideUsesSeen } from '../common/other-side';
import { type ConfigurationSide, SHARED_WRITE_ROLES } from '../services/resource-roles';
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
 * read them and the page looks them up ({@link issuanceConfigLookup}). Provided per page, which shows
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
   * Whether the issuance configuration, and so its trust anchors, is looked up: only for a
   * caller who reads it without managing it. Otherwise nothing is found in it, and the pages
   * say why.
   */
  get issuanceConfigLookup(): IssuanceConfigReferenceLookup {
    return this.issuanceConfigService.referenceLookup;
  }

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
    if (this.issuanceConfigLookup !== 'read') {
      // What an earlier lookup found, with other roles, no longer counts.
      this.issuance.found = false;
      return;
    }
    this.issuance.loading = true;
    try {
      const config = await this.issuanceConfigService.getConfigForReferences();
      this.issuance.found = issuanceConfigNamesTrustAnchor(config, entityId);
    } catch {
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
      this.presentations.failed = true;
    } finally {
      this.presentations.loading = false;
    }
  }
}

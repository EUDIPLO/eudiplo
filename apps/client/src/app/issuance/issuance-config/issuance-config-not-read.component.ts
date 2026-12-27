import { ChangeDetectionStrategy, Component, booleanAttribute, input } from '@angular/core';
import { RouterLink } from '@angular/router';

/**
 * Says that a page did not read the issuance configuration because the caller manages it and
 * the page could not find out whether the tenant has one stored
 * (`IssuanceConfigService.lookUpStoredConfig` answered `not-read`), and where to look
 * instead: the form of Issuer Settings, since its details page does not list what the
 * configuration references. The content names what the page would have looked
 * for and where the form shows it, such as "names this trust anchor (Trust tab, OpenID
 * Federation)". It names the request that got no answer from the backend, and that following the
 * link creates the default too. On a form the link opens in a new tab, so the form keeps what
 * was entered. It suggests no reload: a session signed in with client credentials cannot renew
 * after one.
 */
@Component({
  selector: 'app-issuance-config-not-read',
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    This {{ form() ? 'form' : 'page' }} could not find out whether the tenant has an issuance
    configuration, because the backend did not answer the request for the issuer metadata of the
    tenant (a proxy has to let <code>/.well-known/openid-credential-issuer</code> through). So with
    the <code>issuance:manage</code> role it did not read the configuration: that would create a
    default one for a tenant that has none, and so does opening Issuer Settings. To see whether it
    <ng-content />, open
    <a
      routerLink="/issuance-config"
      [target]="form() ? '_blank' : undefined"
      [attr.rel]="form() ? 'noopener' : null"
      >Issuer Settings{{ form() ? ' (opens in a new tab)' : '' }}</a
    >
    and choose Edit (in guided setup, then Show all settings).
  `,
})
export class IssuanceConfigNotReadComponent {
  /** Set on a form, whose unsaved changes a link in the same tab would put at risk. */
  readonly form = input(false, { transform: booleanAttribute });
}

import { ChangeDetectionStrategy, Component, booleanAttribute, input } from '@angular/core';
import { RouterLink } from '@angular/router';

/**
 * Says that a page did not look into the issuance configuration because the caller manages it
 * (`IssuanceConfigService.referenceLookup` is `would-store-default`), and where to look instead:
 * the form of Issuer Settings, since its details page does not list what the configuration
 * references. The content ends the sentence with what the page would have looked for and where
 * the form shows it, such as "names this trust anchor (Trust tab, OpenID Federation)". On a form
 * the link opens in a new tab, so the form keeps what was entered.
 */
@Component({
  selector: 'app-issuance-config-not-read',
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    With the <code>issuance:manage</code> role, this {{ form() ? 'form' : 'page' }} does not read
    the issuance configuration: that would create a default one for a tenant that has none. Open
    <a
      routerLink="/issuance-config"
      [target]="form() ? '_blank' : undefined"
      [attr.rel]="form() ? 'noopener' : null"
      >Issuer Settings{{ form() ? ' (opens in a new tab)' : '' }}</a
    >
    and choose Edit to see whether it <ng-content />.
  `,
})
export class IssuanceConfigNotReadComponent {
  /** Set on a form, whose unsaved changes a link in the same tab would put at risk. */
  readonly form = input(false, { transform: booleanAttribute });
}

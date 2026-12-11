import {
  booleanAttribute,
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatTooltipModule } from '@angular/material/tooltip';

import { CurrentDocsPageService } from './current-docs-page.service';
import { docsUrl } from './docs-pages';

/**
 * The Documentation button of a page header. Opens the documentation page that the route names
 * (`data: { docs }`) in a new tab, and shows nothing when the route names none. `compact` shows
 * an icon button, for the actions of a detail page.
 */
@Component({
  selector: 'app-docs-link',
  imports: [MatButtonModule, MatIconModule, MatTooltipModule],
  template: `
    @if (url(); as href) {
      @if (compact()) {
        <a
          matIconButton
          [href]="href"
          target="_blank"
          rel="noopener"
          matTooltip="Documentation (opens in a new tab)"
          aria-label="Documentation (opens in a new tab)"
        >
          <mat-icon>description</mat-icon>
        </a>
      } @else {
        <a matButton="outlined" [href]="href" target="_blank" rel="noopener">
          <mat-icon>open_in_new</mat-icon>
          Documentation<span class="visually-hidden"> (opens in a new tab)</span>
        </a>
      }
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DocsLinkComponent {
  private readonly currentPage = inject(CurrentDocsPageService);

  readonly compact = input(false, { transform: booleanAttribute });

  protected readonly url = computed(() => {
    const page = this.currentPage.page();
    return page === undefined ? undefined : docsUrl(page);
  });
}

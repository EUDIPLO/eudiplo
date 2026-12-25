import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import { MatIconModule } from '@angular/material/icon';

/**
 * Says above a page or form what the caller's roles do not let them change
 * there, although they may change the rest: a trust list, federation trust
 * anchor or webhook endpoint that the other side uses (the sentence of
 * `otherSideReason`), or session settings that remove data sooner. Shows
 * nothing while `message` is empty. It can appear after the page, once a
 * lookup or a refused request tells, so it is announced (`role="status"`).
 */
@Component({
  selector: 'app-restriction-notice',
  standalone: true,
  imports: [MatIconModule],
  template: `
    @if (message) {
      <p class="restriction-notice" role="status">
        <mat-icon aria-hidden="true">lock</mat-icon>
        <span>{{ message }}</span>
      </p>
    }
  `,
  styleUrl: './restriction-notice.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RestrictionNoticeComponent {
  @Input({ required: true }) message = '';
}

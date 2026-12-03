import { DatePipe, DecimalPipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  type ElementRef,
  inject,
  Injector,
  Input,
  type OnInit,
  viewChild,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatTableModule } from '@angular/material/table';
import { MatTooltipModule } from '@angular/material/tooltip';
import type { StatusListPublicationDto } from '@eudiplo/sdk-core';
import { focusAfterRenderIfLost } from '../../common/focus-if-lost.util';
import { LoadErrorComponent } from '../../common/load-error.component';
import { copyToClipboard } from '../../utils/copy-to-clipboard';
import { getApiErrorMessage } from '../../utils/error-message';
import { openErrorSnackBar } from '../../utils/error-snackbar';
import { StatusListManagementService } from '../status-list-management.service';

/** Publications per request. */
export const PUBLICATIONS_PER_PAGE = 20;

const TRIGGER_LABELS: Record<StatusListPublicationDto['trigger'], string> = {
  created: 'List created',
  status_changed: 'Status changed',
  refreshed: 'Fetched after expiry',
  key_chain_changed: 'Key chain changed',
  imported: 'Imported',
};

/**
 * The publication history of a status list: every token pair it published,
 * newest first, with the token digests and the number of status changes
 * each one includes.
 */
@Component({
  selector: 'app-status-list-publications',
  imports: [
    DatePipe,
    DecimalPipe,
    MatButtonModule,
    MatCardModule,
    MatIconModule,
    MatProgressSpinnerModule,
    MatTableModule,
    MatTooltipModule,
    LoadErrorComponent,
  ],
  templateUrl: './status-list-publications.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './status-list-publications.component.scss',
})
export class StatusListPublicationsComponent implements OnInit {
  @Input({ required: true }) listId = '';

  readonly displayedColumns = ['timestamp', 'trigger', 'changes', 'expires', 'digests'];

  /** The publications read so far, newest first. */
  publications: StatusListPublicationDto[] = [];
  /** Whether the last page was full, so older publications may follow. */
  hasMore = false;
  /** While the first page loads, with nothing shown yet. */
  loading = true;
  /** While a Reload reads the newest page; the rows shown stay until it answers. */
  reloading = false;
  /** While an older page loads; Load older waits for it. */
  loadingMore = false;
  /** Set when the first page could not be loaded. */
  loadError = '';
  /** Counts the reads, so a read that a Reload replaced changes nothing. */
  private generation = 0;

  /** Takes the focus when the element that had it went away, as after a successful Retry. */
  private readonly tableTitle = viewChild<ElementRef<HTMLElement>>('tableTitle');
  private readonly injector = inject(Injector);
  private readonly snackBar = inject(MatSnackBar);
  private readonly statusListService = inject(StatusListManagementService);

  ngOnInit(): void {
    void this.reload();
  }

  /**
   * Reads the history from the newest publication again. Rows already shown stay, with the
   * focused Reload, until the new page replaces them; a failed Reload then only says so.
   */
  async reload(): Promise<void> {
    const generation = ++this.generation;
    const keepRows = this.publications.length > 0 && !this.loadError;
    const retrying = this.loadError !== '';
    if (keepRows) this.reloading = true;
    else this.loading = true;
    this.loadingMore = false;
    try {
      const page = await this.readPage();
      if (generation !== this.generation) return;
      this.loadError = '';
      this.publications = page;
      this.hasMore = page.length === PUBLICATIONS_PER_PAGE;
      if (retrying) {
        focusAfterRenderIfLost(this.injector, () => this.tableTitle()?.nativeElement);
      }
    } catch (error) {
      if (generation !== this.generation) return;
      console.error('Failed to load the publication history:', error);
      const message = getApiErrorMessage(error, 'Failed to load the publication history');
      if (keepRows) openErrorSnackBar(this.snackBar, message);
      else this.loadError = message;
    } finally {
      if (generation === this.generation) {
        this.loading = false;
        this.reloading = false;
      }
    }
  }

  /** Reads the publications before the oldest one shown. */
  async loadMore(): Promise<void> {
    // Load older stays focusable while it runs (disabledInteractive).
    if (this.loadingMore || this.loading || this.reloading) return;
    const generation = this.generation;
    this.loadingMore = true;
    try {
      const page = await this.readPage(this.publications.at(-1)?.sequence);
      if (generation !== this.generation) return;
      this.publications = [...this.publications, ...page];
      this.hasMore = page.length === PUBLICATIONS_PER_PAGE;
      if (page.length === 0) {
        // The last page was full by chance; Load older goes away, so the title takes the focus.
        this.snackBar.open('No older publications', 'Close', { duration: 3000 });
        focusAfterRenderIfLost(this.injector, () => this.tableTitle()?.nativeElement);
      }
    } catch (error) {
      if (generation !== this.generation) return;
      console.error('Failed to load older publications:', error);
      openErrorSnackBar(
        this.snackBar,
        getApiErrorMessage(error, 'Failed to load older publications')
      );
    } finally {
      if (generation === this.generation) this.loadingMore = false;
    }
  }

  private readPage(beforeSequence?: number): Promise<StatusListPublicationDto[]> {
    return this.statusListService.getPublications(
      this.listId,
      PUBLICATIONS_PER_PAGE,
      beforeSequence
    );
  }

  triggerLabel(trigger: StatusListPublicationDto['trigger']): string {
    return TRIGGER_LABELS[trigger] ?? trigger;
  }

  /** `exp` of the tokens as a date. */
  expiresAt(publication: StatusListPublicationDto): Date {
    return new Date(publication.exp * 1000);
  }

  /** A digest shortened for the table, as copied; the full value is in the copy button's tooltip. */
  shortDigest(digest: string): string {
    return `${digest.slice(0, 'sha-256:'.length + 12)}…`;
  }

  async copyDigest(format: 'JWT' | 'CWT', digest: string): Promise<void> {
    await copyToClipboard(this.snackBar, digest, `${format} digest copied to clipboard`);
  }
}

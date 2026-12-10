import { ChangeDetectionStrategy, Component } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatSelectModule } from '@angular/material/select';
import { MatTableModule } from '@angular/material/table';
import { MatPaginatorModule, type PageEvent } from '@angular/material/paginator';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { DatePipe } from '@angular/common';
import type { DeferredTransactionDto } from '@eudiplo/sdk-core';
import { BaseAsyncListComponent } from '../../common/base-async-list.component';
import { LoadErrorComponent } from '../../common/load-error.component';
import {
  type DeferredFilter,
  DeferredIssuanceService,
  deferredStatusLabel,
} from '../deferred-issuance.service';
import { DocsLinkComponent } from '../../docs/docs-link.component';

/**
 * Deferred issuance transactions, by default those waiting for approval. Each row links to the
 * transaction, where an approver reviews its dataset and approves or rejects it.
 */
@Component({
  selector: 'app-deferred-list',
  imports: [
    DatePipe,
    FormsModule,
    MatButtonModule,
    MatCardModule,
    MatFormFieldModule,
    MatIconModule,
    MatProgressSpinnerModule,
    MatSelectModule,
    MatPaginatorModule,
    MatTableModule,
    RouterModule,
    LoadErrorComponent,
    DocsLinkComponent,
  ],
  templateUrl: './deferred-list.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './deferred-list.component.scss',
})
export class DeferredListComponent extends BaseAsyncListComponent<DeferredTransactionDto> {
  protected readonly loadFailedMessage = 'Failed to load deferred transactions';

  readonly displayedColumns = ['transaction', 'configuration', 'created', 'approvals', 'status'];

  readonly filters: { value: DeferredFilter; label: string }[] = [
    { value: 'awaiting', label: 'Waiting for approval' },
    { value: 'pending', label: 'All pending' },
    { value: 'rejected', label: 'Rejected' },
    { value: 'ready', label: 'Issued, not yet fetched' },
    { value: 'retrieved', label: 'Fetched by the wallet' },
    { value: 'failed', label: 'Failed' },
    { value: 'expired', label: 'Expired' },
    { value: 'all', label: 'All' },
  ];
  filter: DeferredFilter = 'awaiting';
  /** Matching transactions, over all pages. */
  total = 0;
  /** Zero-based page index, as the paginator counts. */
  pageIndex = 0;
  readonly pageSize = 25;
  /** Counts loads, so the response of a filter or page left meanwhile is dropped. */
  private loadSequence = 0;

  readonly statusLabel = deferredStatusLabel;

  constructor(
    private readonly deferred: DeferredIssuanceService,
    private readonly route: ActivatedRoute,
    private readonly router: Router
  ) {
    super();
    // The filter and page live in the URL, so Back from a transaction returns to them.
    const params = this.route.snapshot.queryParamMap;
    const filter = params.get('filter');
    if (this.filters.some((option) => option.value === filter)) {
      this.filter = filter as DeferredFilter;
    }
    const page = Number(params.get('page'));
    if (Number.isInteger(page) && page > 1) this.pageIndex = page - 1;
    this.rememberQuery();
  }

  get transactions(): DeferredTransactionDto[] {
    return this.items;
  }

  protected async fetchItems(): Promise<DeferredTransactionDto[]> {
    const sequence = ++this.loadSequence;
    // A load superseded by a later filter or page never settles, so neither its items nor its
    // error replace those of the latest load, and the spinner stays until that one answers.
    const superseded = () => new Promise<never>(() => undefined);
    let page: Awaited<ReturnType<DeferredIssuanceService['list']>>;
    try {
      page = await this.deferred.list(this.filter, this.pageIndex + 1, this.pageSize);
    } catch (error) {
      if (sequence !== this.loadSequence) return superseded();
      throw error;
    }
    if (sequence !== this.loadSequence) return superseded();
    // The page no longer exists, for example after decisions or from an old link: show the last
    // page that does instead of an empty state.
    if (page.items.length === 0 && page.total > 0 && this.pageIndex > 0) {
      this.pageIndex = Math.max(0, Math.ceil(page.total / this.pageSize) - 1);
      this.rememberQuery();
      void this.router.navigate([], {
        relativeTo: this.route,
        queryParams: { page: this.pageIndex > 0 ? this.pageIndex + 1 : null },
        queryParamsHandling: 'merge',
        replaceUrl: true,
      });
      return this.fetchItems();
    }
    this.total = page.total;
    return page.items;
  }

  filterLabel(): string {
    return this.filters.find((entry) => entry.value === this.filter)?.label ?? '';
  }

  changeFilter(filter: DeferredFilter): void {
    this.filter = filter;
    this.pageIndex = 0;
    this.reload();
  }

  changePage(event: PageEvent): void {
    this.pageIndex = event.pageIndex;
    this.reload();
  }

  private reload(): void {
    this.rememberQuery();
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: {
        filter: this.filter === 'awaiting' ? null : this.filter,
        page: this.pageIndex > 0 ? this.pageIndex + 1 : null,
      },
      replaceUrl: true,
    });
    void this.loadItems();
  }

  /** Keeps the filter and page for the Back link of a transaction. */
  private rememberQuery(): void {
    this.deferred.listQuery = {
      ...(this.filter === 'awaiting' ? {} : { filter: this.filter }),
      ...(this.pageIndex > 0 ? { page: String(this.pageIndex + 1) } : {}),
    };
  }
}

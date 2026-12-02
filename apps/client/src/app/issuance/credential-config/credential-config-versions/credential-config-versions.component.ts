import { ChangeDetectionStrategy, Component, inject, input, type OnChanges } from '@angular/core';
import { DatePipe, JsonPipe } from '@angular/common';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatIconModule } from '@angular/material/icon';
import { MatTableModule } from '@angular/material/table';
import {
  CredentialConfigService,
  type CredentialConfigVersion,
} from '../credential-config.service';
import { getApiErrorMessage, hasHttpStatus } from '../../../utils/error-message';

/**
 * The version history of a credential configuration: every stored version, newest first, the
 * fields each one changed and its content on request. Sessions record the version they were
 * issued under, so earlier versions stay readable.
 */
@Component({
  selector: 'app-credential-config-versions',
  imports: [DatePipe, JsonPipe, MatButtonModule, MatCardModule, MatIconModule, MatTableModule],
  templateUrl: './credential-config-versions.component.html',
  styleUrl: './credential-config-versions.component.scss',
  changeDetection: ChangeDetectionStrategy.Eager,
})
export class CredentialConfigVersionsComponent implements OnChanges {
  private readonly service = inject(CredentialConfigService);

  /** ID of the credential configuration. */
  readonly configId = input.required<string>();
  /** Its current version, marked in the table; a change reloads the history. */
  readonly currentVersion = input<number | undefined>();
  /** A version to open, such as the one a session recorded. */
  readonly openAt = input<number | undefined>();

  readonly columns = ['version', 'createdAt', 'changed', 'actions'];
  versions: CredentialConfigVersion[] = [];
  loading = false;
  error = '';
  /** The ID never had a version (an unknown ID): the card shows nothing. */
  missing = false;
  /** The version whose content shows below the table. */
  openVersion?: CredentialConfigVersion;

  ngOnChanges(): void {
    void this.load();
  }

  async load(): Promise<void> {
    this.loading = true;
    this.error = '';
    this.missing = false;
    try {
      this.versions = await this.service.getVersions(this.configId());
      const open = this.openVersion?.version ?? this.openAt();
      this.openVersion = this.versions.find((version) => version.version === open);
    } catch (error) {
      if (hasHttpStatus(error, 404)) {
        this.missing = true;
        return;
      }
      this.error = getApiErrorMessage(error, 'Failed to load the version history');
    } finally {
      this.loading = false;
    }
  }

  toggle(version: CredentialConfigVersion): void {
    this.openVersion = this.openVersion?.version === version.version ? undefined : version;
  }

  /**
   * The top-level fields this version changed against the one before it, such as "lifeTime";
   * "Created" for the first stored version.
   */
  changedFields(version: CredentialConfigVersion): string {
    const index = this.versions.indexOf(version);
    const previous = this.versions[index + 1];
    if (!previous) return 'Created';
    const keys = new Set([...Object.keys(version.content), ...Object.keys(previous.content)]);
    const changed = [...keys]
      .filter((key) => canonical(version.content[key]) !== canonical(previous.content[key]))
      .sort((left, right) => left.localeCompare(right));
    return changed.length ? changed.join(', ') : 'No field changed';
  }
}

/** JSON with sorted keys and without unset members, as the backend compares versions. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined && item !== null)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { describe, expect, it, vi } from 'vitest';

import { SchemaBrowserComponent } from './schema-browser.component';
import { type ResolvedSchema, SchemaBrowserService } from './schema-browser.service';

const SCHEMA_URL = 'https://catalog.example/schema-metadata/pid';

const resolved = (signer: ResolvedSchema['signer']): ResolvedSchema => ({
  signedJwt: 'header.payload.signature',
  signer,
  schema: {
    id: SCHEMA_URL,
    version: '1.0.0',
    supportedFormats: ['dc+sd-jwt'],
    schemaURIs: [],
    trustedAuthorities: [],
    resolvedReferences: [],
    dcqlQuery: { credentials: [{ id: 'credential-1', format: 'dc+sd-jwt' }] },
  },
});

function createDialog(fetchSchema: () => Promise<ResolvedSchema>) {
  TestBed.configureTestingModule({
    imports: [SchemaBrowserComponent],
    providers: [
      { provide: MAT_DIALOG_DATA, useValue: {} },
      { provide: MatDialogRef, useValue: { close: vi.fn() } },
    ],
  });
  TestBed.overrideComponent(SchemaBrowserComponent, {
    set: { providers: [{ provide: SchemaBrowserService, useValue: { fetchSchema } }] },
  });
  const fixture = TestBed.createComponent(SchemaBrowserComponent);
  fixture.componentInstance.urlControl.setValue(SCHEMA_URL);
  return fixture;
}

function textOf(fixture: ReturnType<typeof createDialog>): string {
  fixture.detectChanges();
  return ((fixture.nativeElement as HTMLElement).textContent ?? '').replace(/\s+/g, ' ');
}

async function open(fetchSchema: () => Promise<ResolvedSchema>): Promise<string> {
  const fixture = createDialog(fetchSchema);
  await fixture.componentInstance.fetchSchemaMetadata();
  return textOf(fixture);
}

describe('SchemaBrowserComponent', () => {
  it('names the URL the schema was loaded from after the field has changed', async () => {
    const fixture = createDialog(() =>
      Promise.resolve(resolved({ subject: 'CN=Example Catalog', verified: false }))
    );
    await fixture.componentInstance.fetchSchemaMetadata();
    fixture.componentInstance.urlControl.setValue('https://other.example/schema');
    expect(textOf(fixture)).toContain(`Loaded from: ${SCHEMA_URL}`);
  });

  it('starts no second request while one is running', async () => {
    const fetchSchema = vi.fn(() =>
      Promise.resolve(resolved({ subject: 'CN=Example Catalog', verified: false }))
    );
    const dialog = createDialog(fetchSchema).componentInstance;
    await Promise.all([dialog.fetchSchemaMetadata(), dialog.fetchSchemaMetadata()]);
    expect(fetchSchema).toHaveBeenCalledTimes(1);
  });

  it('shows who signed the schema and that the signer is not verified', async () => {
    const text = await open(() =>
      Promise.resolve(resolved({ subject: 'C=DE, CN=Example Catalog', verified: false }))
    );
    expect(text).toContain('Signed by: C=DE, CN=Example Catalog');
    expect(text).toContain('Signer not verified.');
  });

  it('says so when the certificate has no name', async () => {
    const text = await open(() => Promise.resolve(resolved({ subject: '', verified: false })));
    expect(text).toContain('Signed by: Certificate without a name');
  });

  it('shows no warning for a verified signer', async () => {
    const text = await open(() =>
      Promise.resolve(resolved({ subject: 'CN=Example Catalog', verified: true }))
    );
    expect(text).toContain('Signed by: CN=Example Catalog');
    expect(text).not.toContain('not verified');
  });

  it('shows why the backend refused the schema', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const text = await open(() =>
      Promise.reject({ statusCode: 400, message: 'The schema metadata response is invalid' })
    );
    expect(text).toContain('The schema metadata response is invalid');
  });
});

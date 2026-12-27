import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { schemaUrl } from '@eudiplo/config-format/config-format.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { JwtService } from '../../../../services/jwt.service';
import { registerFieldFocus } from '../../../../common/field-to-fix.util';
import { EditorComponent } from '../../../../utils/editor/editor.component';
import { EditorStub } from '../../../../utils/editor/editor.testing';
import { JsonViewDialogComponent, type JsonViewDialogData } from './json-view-dialog.component';

describe('JsonViewDialogComponent copy', () => {
  afterEach(() => {
    delete (navigator as { clipboard?: Clipboard }).clipboard;
  });

  const create = (open = vi.fn()) =>
    new JsonViewDialogComponent(
      {} as never,
      { title: 'Config', jsonData: { id: 'pid' }, readonly: false } as never,
      { open } as never,
      {} as never
    );

  it('copies what the editor shows, including edits', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const component = create();
    component.jsonControl.setValue('{ "id": "edited" }');

    await component.copyJson();

    expect(writeText).toHaveBeenCalledWith('{ "id": "edited" }');
  });

  it('says to copy the JSON from the editor by hand when nothing was copied', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    const open = vi.fn();

    await create(open).copyJson();

    expect(open).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledWith(
      'Could not copy the JSON. Select it in the editor and copy it by hand.',
      'Close',
      expect.objectContaining({ duration: expect.any(Number) })
    );
  });
});

describe('JsonViewDialogComponent Apply Changes', () => {
  async function render(
    save?: JsonViewDialogData['save'],
    more: Partial<JsonViewDialogData> = {},
    canImport = true
  ) {
    const close = vi.fn();
    const snackBar = { open: vi.fn() };
    await TestBed.configureTestingModule({
      imports: [JsonViewDialogComponent],
      providers: [
        { provide: MatDialogRef, useValue: { close } },
        { provide: JwtService, useValue: { canUseConfigPortability: () => canImport } },
        {
          provide: MAT_DIALOG_DATA,
          useValue: { title: 'Config', jsonData: { id: 'pid' }, readonly: false, save, ...more },
        },
      ],
    })
      .overrideComponent(JsonViewDialogComponent, {
        remove: { imports: [EditorComponent] },
        add: { imports: [EditorStub] },
      })
      // The component imports MatSnackBarModule, whose provider wins over a root provider.
      .overrideProvider(MatSnackBar, { useValue: snackBar })
      .compileComponents();
    const fixture = TestBed.createComponent(JsonViewDialogComponent);
    fixture.detectChanges();
    const page = fixture.nativeElement as HTMLElement;
    const button = (label: string) =>
      [...page.querySelectorAll('button')].find((b) => b.textContent?.includes(label))!;
    const apply = button('Apply Changes');
    const cancel = button('Cancel');
    // Stands in for the editor's own focus, which puts the focus on Monaco's input.
    const focusEditor = vi.fn();
    registerFieldFocus(page.querySelector('app-editor')!, focusEditor);
    return { fixture, close, snackBar, apply, cancel, focusEditor };
  }

  it('says why invalid JSON cannot be applied, focuses the editor and keeps the dialog open', async () => {
    const { fixture, close, snackBar, apply, focusEditor } = await render();
    // The editor reports JSON it cannot parse as `invalidJson`.
    fixture.componentInstance.jsonControl.setErrors({ invalidJson: true });
    fixture.detectChanges();
    expect(apply.disabled).toBe(false);

    apply.click();

    expect(snackBar.open).toHaveBeenCalledWith(
      'Fix the JSON first: it is not valid JSON.',
      'Close',
      expect.anything()
    );
    expect(focusEditor).toHaveBeenCalledOnce();
    expect(close).not.toHaveBeenCalled();
  });

  it('asks for JSON when the editor is empty', async () => {
    const { fixture, close, snackBar, apply, focusEditor } = await render();
    fixture.componentInstance.jsonControl.setValue('');

    apply.click();

    expect(snackBar.open.mock.lastCall?.[0]).toBe('Enter the JSON to apply.');
    expect(focusEditor).toHaveBeenCalledOnce();
    expect(close).not.toHaveBeenCalled();
  });

  it('says why JSON that does not match the schema cannot be applied', async () => {
    const { fixture, close, snackBar, apply, focusEditor } = await render();
    // The editor reports a schema mismatch as `invalidSchema` with its message.
    fixture.componentInstance.jsonControl.setErrors({
      invalidSchema: 'must have required property id',
    });

    apply.click();

    expect(snackBar.open.mock.lastCall?.[0]).toBe(
      'Fix the JSON first: must have required property id'
    );
    expect(focusEditor).toHaveBeenCalledOnce();
    expect(close).not.toHaveBeenCalled();
  });

  it('keeps the dialog open with the edited JSON when the save fails', async () => {
    const save = vi.fn().mockResolvedValue(false);
    const { fixture, close, apply } = await render(save);
    const edited = '{ "id": "edited" }';
    fixture.componentInstance.jsonControl.setValue(edited);

    apply.click();
    await vi.waitFor(() => expect(fixture.componentInstance.saving).toBe(false));

    expect(save).toHaveBeenCalledWith({ id: 'edited' });
    expect(close).not.toHaveBeenCalled();
    expect(fixture.componentInstance.jsonControl.value).toBe(edited);
  });

  it('shows a refusal of the save under the editor until the JSON changes', async () => {
    const reason = "providers[0] ('hsm') is a pkcs11 provider";
    const save = vi.fn().mockResolvedValue(reason);
    const { fixture, close, snackBar, apply, focusEditor } = await render(save);
    const edited = '{ "id": "edited" }';
    fixture.componentInstance.jsonControl.setValue(edited);

    apply.click();
    await vi.waitFor(() => expect(fixture.componentInstance.saving).toBe(false));

    expect(close).not.toHaveBeenCalled();
    expect(snackBar.open).not.toHaveBeenCalled();
    expect(focusEditor).toHaveBeenCalledOnce();
    expect(fixture.componentInstance.editorErrors).toEqual({ refused: reason });
    expect(fixture.componentInstance.jsonControl.value).toBe(edited);

    fixture.componentInstance.jsonControl.setValue('{ "id": "fixed" }');
    expect(fixture.componentInstance.editorErrors).toBeNull();
  });

  it('cannot be closed or applied again while the save runs, and closes when it succeeds', async () => {
    let finish!: (saved: boolean) => void;
    const save = vi.fn().mockReturnValue(new Promise<boolean>((done) => (finish = done)));
    const { fixture, close, apply, cancel } = await render(save);

    apply.click();
    fixture.detectChanges();
    expect(apply.getAttribute('aria-disabled')).toBe('true');
    expect(apply.getAttribute('aria-busy')).toBe('true');
    expect(cancel.disabled).toBe(true);
    apply.click();
    expect(save).toHaveBeenCalledOnce();
    expect(close).not.toHaveBeenCalled();

    finish(true);
    await vi.waitFor(() => expect(close).toHaveBeenCalledWith({ id: 'pid' }));
  });

  it('applies valid JSON', async () => {
    const { close, apply, focusEditor } = await render();

    apply.click();

    expect(close).toHaveBeenCalledWith({ id: 'pid' });
    expect(focusEditor).not.toHaveBeenCalled();
  });

  describe('with a configuration document', () => {
    const resource = { kind: 'PresentationConfig', id: 'pid' } as const;
    const notes = (fixture: { nativeElement: HTMLElement }) =>
      fixture.nativeElement.querySelector('[role="status"]')!.textContent;

    it('shows and applies the settings of a pasted document', async () => {
      const { fixture, close, apply } = await render(undefined, { resource });
      const { jsonControl } = fixture.componentInstance;
      expect(notes(fixture)?.trim()).toBe('');

      // The editor hands over JSON it could parse as the parsed value.
      jsonControl.setValue({
        $schema: schemaUrl('PresentationConfig'),
        spec: { id: 'pid', description: 'From the file' },
      } as never);
      fixture.detectChanges();

      const spec = { id: 'pid', description: 'From the file' };
      expect(jsonControl.value).toBe(JSON.stringify(spec, null, 2));
      expect(fixture.componentInstance.editorErrors).toBeNull();
      expect(notes(fixture)).toContain('Configuration file recognized');

      apply.click();
      expect(close).toHaveBeenCalledWith(spec);
    });

    it('says only why a document of another kind cannot be applied, until it is replaced', async () => {
      const { fixture, close, snackBar, apply, focusEditor } = await render(undefined, {
        resource,
      });
      const { jsonControl } = fixture.componentInstance;
      const document = { $schema: schemaUrl('CredentialConfig'), spec: { id: 'pid' } };
      jsonControl.setValue(document as never);
      jsonControl.setErrors({ invalidSchema: "root must have required property 'id'" });
      const problem =
        'This file configures a credential config, but this page edits a verification config.';
      fixture.detectChanges();
      const alert = () => (fixture.nativeElement as HTMLElement).querySelector('[role="alert"]');
      expect(alert()?.textContent).toBe(problem);
      expect(fixture.componentInstance.editorErrors).toBeNull();
      expect(jsonControl.value).toBe(document);

      apply.click();

      expect(close).not.toHaveBeenCalled();
      expect(snackBar.open.mock.lastCall?.[0]).toBe(problem);
      expect(focusEditor).toHaveBeenCalledOnce();

      jsonControl.setValue({ id: 'pid' } as never);
      fixture.detectChanges();
      expect(alert()).toBeNull();
      apply.click();
      expect(close).toHaveBeenCalledWith({ id: 'pid' });
    });

    it('leaves a document as it is in a view that edits no such resource', async () => {
      const { fixture } = await render();
      const document = { $schema: schemaUrl('PresentationConfig'), spec: { id: 'pid' } };
      fixture.componentInstance.jsonControl.setValue(document as never);

      expect(fixture.componentInstance.jsonControl.value).toBe(document);
      expect(fixture.componentInstance.editorErrors).toBeNull();
    });

    const settingsNotInForm = () => ['skewSeconds'];
    const paste = (fixture: ComponentFixture<JsonViewDialogComponent>, json: unknown) => {
      fixture.componentInstance.jsonControl.setValue(json as never);
      fixture.detectChanges();
    };
    const document = (spec: Record<string, unknown>) => ({
      $schema: schemaUrl('PresentationConfig'),
      spec,
    });

    it('names settings the form cannot hold and where to import them', async () => {
      const { fixture } = await render(undefined, { resource, settingsNotInForm });
      paste(fixture, document({ id: 'pid', skewSeconds: 5 }));
      expect(notes(fixture)).toContain('This page cannot set skewSeconds, so');
      expect(notes(fixture)).not.toContain('administrator');
    });

    it('sends a caller who may not import files to a tenant administrator', async () => {
      const { fixture } = await render(undefined, { resource, settingsNotInForm }, false);
      paste(fixture, document({ id: 'pid', skewSeconds: 5 }));
      expect(notes(fixture)).toContain('ask a tenant administrator to import');
    });

    it('names images given by file name, until a file it refuses replaces the settings', async () => {
      const { fixture } = await render(undefined, { resource: { kind: 'CredentialConfig' } });
      const display = [{ logo: { uri: 'logo.png' } }];
      paste(fixture, { $schema: schemaUrl('CredentialConfig'), spec: { config: { display } } });
      expect(notes(fixture)).toContain('Images are named by file name (logo.png)');

      paste(fixture, document({ id: 'pid' }));
      expect(fixture.componentInstance.documentProblem).not.toBe('');
      expect(notes(fixture)?.trim()).toBe('');
    });

    it('drops what it said about the file once that no longer holds', async () => {
      const { fixture } = await render(undefined, { resource });
      const spec = { id: 'other', redirectUri: '${SHOP}/a', description: '${NAME}' };
      paste(fixture, document(spec));
      expect(notes(fixture)).toContain('Its ID other is not used: the ID stays pid.');
      expect(notes(fixture)).toContain('Replace ${SHOP}, ${NAME} with the value');

      paste(fixture, { ...spec, redirectUri: 'https://shop.example/a' });
      expect(notes(fixture)).not.toContain('Its ID');
      expect(notes(fixture)).toContain('Replace ${NAME} with the value');

      // Text that does not parse is JSON being typed.
      paste(fixture, '{ "id": ');
      expect(notes(fixture)).toContain('Replace ${NAME} with the value');

      paste(fixture, { id: 'pid' });
      expect(notes(fixture)?.trim()).toBe('');
    });
  });
});

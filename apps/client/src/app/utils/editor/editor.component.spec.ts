import { ComponentFixture, TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { provideMonacoEditor } from 'ngx-monaco-editor-v2';

import { focusField } from '../../common/field-to-fix.util';
import { EditorComponent } from './editor.component';
import { credentialConfigSchema, SchemaValidation, transactionDataArraySchema } from '../schemas';

describe('EditorComponent', () => {
  let component: EditorComponent;
  let fixture: ComponentFixture<EditorComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [EditorComponent],
      providers: [provideMonacoEditor()],
    }).compileComponents();

    fixture = TestBed.createComponent(EditorComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('shows a refusal of the backend under the editor as an alert', () => {
    // A schema gives the editor its model, which it renders the errors with.
    fixture.componentRef.setInput('schema', transactionDataArraySchema);
    fixture.componentRef.setInput('errors', {
      refused: "providers[0] ('hsm') is a pkcs11 provider",
    });
    fixture.detectChanges();

    const alert = (fixture.nativeElement as HTMLElement).querySelector('mat-error[role="alert"]');
    expect(alert?.textContent?.trim()).toBe("providers[0] ('hsm') is a pkcs11 provider");
  });

  it('validates a transaction data array with its supplied schema', () => {
    fixture.componentRef.setInput('schema', transactionDataArraySchema);
    fixture.detectChanges();
    component.writeValue([{ type: 'payment', credential_ids: ['pid'], amount: 100 }]);

    expect(component.validate()).toBeNull();
  });

  it('explains a pattern error with the field description instead of the pattern', () => {
    fixture.componentRef.setInput('schema', credentialConfigSchema);
    fixture.detectChanges();
    component.writeValue({
      id: 'pid',
      config: {
        format: 'dc+sd-jwt',
        display: [{ name: 'PID', locale: 'en-US', text_color: 'navy' }],
      },
      fields: [],
    });

    const message = component.validate()?.['invalidSchema'] as string;
    expect(message).toContain('config.display.0.text_color has the wrong format.');
    expect(message).toContain('CSS Color Level 3');
    expect(message).not.toContain('^(?:');
  });

  it('keeps the pattern of a short one, which says which characters fit', () => {
    fixture.componentRef.setInput(
      'schema',
      new SchemaValidation({
        $id: 'https://example.com/short-pattern.schema.json',
        type: 'object',
        properties: { id: { type: 'string', pattern: '^[a-z]+$', description: 'Identifier.' } },
      })
    );
    fixture.detectChanges();
    component.writeValue({ id: 'A1' });

    expect(component.validate()?.['invalidSchema']).toBe('id must match pattern "^[a-z]+$"');
  });

  describe('focus', () => {
    /** Stands in for the Monaco editor, which does not load under jsdom. */
    const monaco = () => ({
      focus: vi.fn(),
      onDidChangeModelDecorations: () => ({ dispose: () => undefined }),
    });

    it('moves focus into Monaco', () => {
      const editor = monaco();
      component.onEditorInit(editor);

      component.focus();

      expect(editor.focus).toHaveBeenCalledTimes(1);
    });

    it('focuses Monaco once it has loaded when asked before', () => {
      component.focus();
      const editor = monaco();

      component.onEditorInit(editor);

      expect(editor.focus).toHaveBeenCalledTimes(1);
    });

    it('leaves the focus the user moved while Monaco was loading', () => {
      component.focus();
      const elsewhere = document.body.appendChild(document.createElement('button'));
      elsewhere.focus();
      const editor = monaco();

      component.onEditorInit(editor);

      expect(editor.focus).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(elsewhere);
      elsewhere.remove();
    });

    it.each([
      ['keeps the focus of a user typing in it when the value is replaced', true],
      ['takes no focus when the value is replaced while it had none', false],
    ])('%s', (_, focused) => {
      component.writeValue('{}');
      component.onEditorInit({ ...monaco(), hasTextFocus: () => focused });
      component.writeValue('{ "id": "a1" }');
      // The new model makes ngx-monaco-editor create Monaco again.
      const recreated = monaco();

      component.onEditorInit(recreated);

      expect(recreated.focus).toHaveBeenCalledTimes(focused ? 1 : 0);
    });

    it("is how a form's Save focuses the field, until the editor is destroyed", () => {
      const editor = monaco();
      component.onEditorInit(editor);
      const host = fixture.nativeElement as HTMLElement;

      focusField(host);
      expect(editor.focus).toHaveBeenCalledTimes(1);

      fixture.destroy();
      focusField(host);
      expect(editor.focus).toHaveBeenCalledTimes(1);
    });
  });
});

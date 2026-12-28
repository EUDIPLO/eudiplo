import { CONFIG_FORMATS, schemaUrl } from '@eudiplo/config-format/config-format.js';
import { describe, expect, it } from 'vitest';
import { imageFileNames, readConfigDocument } from './config-document-json';

const kind = 'PresentationConfig';
const document = (spec: Record<string, unknown>, $schema = schemaUrl(kind)) => ({
  $schema,
  metadata: { generation: 3 },
  spec,
});

describe('readConfigDocument', () => {
  it('reads the settings of a downloaded document', () => {
    const spec = { id: 'pid', dcql_query: { credentials: [] } };
    const reading = readConfigDocument(document(spec), { kind });

    expect(reading).toEqual({
      spec,
      notes: ['Configuration file recognized: the editor shows its settings (spec).'],
      placeholders: [],
    });
  });

  it.each([
    ['settings without an envelope', { id: 'pid', dcql_query: {} }],
    ['settings the editor added $schema to', { $schema: 'x', id: 'pid' }],
    ['text that is no JSON', '{ "id":'],
    ['nothing', null],
  ])('leaves %s alone', (_, json) => {
    expect(readConfigDocument(json, { kind })).toBeUndefined();
  });

  it('refuses a document of another kind, naming both', () => {
    const reading = readConfigDocument(document({ id: 'pid' }, schemaUrl('CredentialConfig')), {
      kind,
    });

    expect(reading).toEqual({
      problem:
        'This file configures a credential config, but this page edits a verification config.',
    });
  });

  it('refuses an older format version and says where it is upgraded', () => {
    const current = CONFIG_FORMATS[kind].version;
    const reading = readConfigDocument(document({ id: 'pid' }, schemaUrl(kind, current - 1)), {
      kind,
    });

    expect(reading?.problem).toContain(`older format version ${current - 1}`);
    expect(reading?.problem).toContain('Settings > Config Portability');
  });

  it('names the right schema URL when only the domain was replaced', () => {
    const former = schemaUrl(kind, 6);
    const reading = readConfigDocument(
      document({ id: 'pid' }, former.replace('eudiplo.dev', 'eudiplo.com')),
      { kind }
    );

    expect(reading?.problem).toContain(`version 6 is ${former}`);
  });

  it('sends a caller who may not import files to a tenant administrator', () => {
    const older = document({ id: 'pid' }, schemaUrl(kind, CONFIG_FORMATS[kind].version - 1));

    expect(readConfigDocument(older, { kind }, false)?.problem).toContain(
      'Ask a tenant administrator to import the file'
    );
    expect(readConfigDocument(older, { kind }, true)?.problem).not.toContain('administrator');
  });

  it('gives a file without an ID the one of the edited resource', () => {
    expect(readConfigDocument(document({}), { kind, id: 'age-check' })).toMatchObject({
      spec: { id: 'age-check' },
      notes: { length: 1 },
    });
  });

  it('refuses a newer format version and an unknown schema', () => {
    const current = CONFIG_FORMATS[kind].version;
    expect(
      readConfigDocument(document({}, schemaUrl(kind, current + 1)), { kind })?.problem
    ).toMatch(/^This file comes from a newer EUDIPLO release: .*Update this instance first\.$/);
    expect(readConfigDocument(document({}, 'https://example.com/x.json'), { kind })?.problem).toBe(
      'This file cannot be used here: Unknown configuration schema: https://example.com/x.json.'
    );
  });

  it('keeps the ID of the edited resource and says that the one of the file is not used', () => {
    const input = document({ id: 'pid', description: 'PID' });
    const reading = readConfigDocument(input, { kind, id: 'age-check' });

    expect(reading).toMatchObject({ spec: { id: 'age-check', description: 'PID' } });
    expect(reading).toHaveProperty(
      'notes',
      expect.arrayContaining(['Its ID pid is not used: the ID stays age-check.'])
    );
    expect(input.spec['id']).toBe('pid');
  });

  it('says nothing about the ID when it is the one of the edited resource', () => {
    const reading = readConfigDocument(document({ id: 'pid' }), { kind, id: 'pid' });

    expect(reading).toHaveProperty('notes.length', 1);
  });

  it('reads escaped text as the text it stands for, which is no placeholder', () => {
    const reading = readConfigDocument(document({ id: 'pid', description: 'Costs $${PRICE}' }), {
      kind,
    });

    expect(reading).toMatchObject({ spec: { description: 'Costs ${PRICE}' }, placeholders: [] });
  });

  it('lists the placeholders only the config folder fills in, but no secret references', () => {
    const reading = readConfigDocument(
      document({ id: 'pid', redirectUri: '${SHOP_URL}/done', secret: '${env:SHOP_KEY}' }),
      { kind }
    );

    expect(reading).toMatchObject({
      spec: { redirectUri: '${SHOP_URL}/done' },
      placeholders: ['${SHOP_URL}'],
    });
  });
});

describe('imageFileNames', () => {
  const display = [
    { logo: { uri: 'logo.png' }, background_image: { uri: 'https://a.example/b.png' } },
    { logo: { uri: 'logo.png' }, background_image: { uri: 'card.png' } },
    { name: 'Without images' },
  ];

  it('names no data of an embedded image, which the backend leaves out too', () => {
    const logo = { uri: 'data:image/png;base64,AAAA' };
    expect(imageFileNames({ display: [{ logo }] })).toEqual(['an embedded data: image']);
  });

  it('names the images of the display entries without a URL, each once', () => {
    expect(imageFileNames({ config: { display } })).toEqual(['logo.png', 'card.png']);
    expect(imageFileNames({ display })).toEqual(['logo.png', 'card.png']);
  });

  it('leaves out the logo of type metadata, which may hold the image itself', () => {
    const logo = { uri: 'data:image/png;base64,AAAA' };
    expect(imageFileNames({ vct: { display: [{ rendering: { simple: { logo } } }] } })).toEqual([]);
  });
});

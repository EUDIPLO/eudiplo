import { describe, expect, it } from 'vitest';
import { CLAIM_FORMAT_LABELS, claimFormatOf, matchesClaimFormat } from './claim-formats';

describe('claim formats', () => {
  it('knows the byte format and labels it', () => {
    expect(claimFormatOf({ format: 'byte' })).toBe('byte');
    expect(CLAIM_FORMAT_LABELS.byte).toBe('Bytes (base64)');
  });

  it('accepts base64 and base64url bytes and refuses data URLs', () => {
    expect(matchesClaimFormat('byte', '/9j/4AAQ')).toBe(true);
    expect(matchesClaimFormat('byte', '_9j_4AAQ')).toBe(true);
    expect(matchesClaimFormat('byte', '')).toBe(true);
    expect(matchesClaimFormat('byte', 'data:image/jpeg;base64,/9j/4AAQ')).toBe(false);
  });
});

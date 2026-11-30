import { describe, it, expect } from 'vitest';
import { isNewer } from '../src/ui/changelog';

describe('changelog after an update', () => {
  it('compares versions as numbers', () => {
    expect(isNewer('1.2.0', '1.1.0')).toBe(true);
    expect(isNewer('1.10.0', '1.9.3')).toBe(true);
    expect(isNewer('2.0', '1.9.9')).toBe(true);
    expect(isNewer('1.2.0', '1.2.0')).toBe(false);
    expect(isNewer('1.1.0', '1.2.0')).toBe(false);
    expect(isNewer('1.2.0', 'garbage')).toBe(true);
    expect(isNewer('dev', '1.0.0')).toBe(false);
  });
});

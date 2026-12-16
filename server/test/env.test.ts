import { isDevMode } from '../src/env';

describe('isDevMode', () => {
  it.each(['true', 'TRUE', 'True', ' true ', '\ttrue\n'])('is on for %j', (value) => {
    expect(isDevMode({ DEV_MODE: value })).toBe(true);
  });

  it.each(['false', '', ' ', '1', 'yes', 'on', 'truee', 't'])('is off for %j', (value) => {
    expect(isDevMode({ DEV_MODE: value })).toBe(false);
  });

  it('is off when the key is missing', () => {
    expect(isDevMode({ OTHER: 'true' })).toBe(false);
  });

  it('is off when env is null or undefined', () => {
    expect(isDevMode(null)).toBe(false);
    expect(isDevMode(undefined)).toBe(false);
  });

  it('is off when the value is not a string', () => {
    expect(isDevMode({ DEV_MODE: true as unknown as string })).toBe(false);
  });

  it('only reads DEV_MODE, case-sensitively', () => {
    expect(isDevMode({ dev_mode: 'true' })).toBe(false);
  });
});

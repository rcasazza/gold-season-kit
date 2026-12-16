import { isStorageVersionConflict, rankOrNull } from '../src/nakama';

describe('isStorageVersionConflict', () => {
  it('matches the version-check rejection', () => {
    expect(isStorageVersionConflict(new Error('failed to write storage objects: Storage write rejected - version check failed.'))).toBe(true);
  });
  it('matches when the error is a plain string', () => {
    expect(isStorageVersionConflict('Storage write rejected - version check failed.')).toBe(true);
  });
  it('does not match a permission rejection with the same prefix', () => {
    expect(isStorageVersionConflict(new Error('failed to write storage objects: Storage write rejected - permission denied.'))).toBe(false);
  });
  it.each([null, undefined, {}, { message: 5 }, new Error('db down')])('does not match %p', (e) => {
    expect(isStorageVersionConflict(e)).toBe(false);
  });
});

describe('rankOrNull', () => {
  it.each([[1, 1], [20, 20]])('keeps rank %p', (r, out) => expect(rankOrNull(r)).toBe(out));
  it.each([0, -1, undefined, null])('maps %p to null', (r) => expect(rankOrNull(r as number)).toBeNull());
});

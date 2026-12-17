import { DAILY_COLLECTION, DEV_COLLECTION } from '../src/daily';
import { Code } from '../src/errors';
import { beforeDeleteStorageObjects, beforeWriteStorageObjects, PROTECTED_COLLECTIONS } from '../src/guard';
import { CLAIMS_COLLECTION, RESULTS_COLLECTION, RETRY_COLLECTION, REWARDS_COLLECTION } from '../src/rewards';
import { RATE_LIMIT_COLLECTION } from '../src/season';
import { FakeNakama } from './fakeNakama';
import { expectRpcError, makeCtx, makeLogger } from './helpers';

const nk = new FakeNakama().asNk();
const ctx = makeCtx({ userId: 'u1' });

describe('storage guards', () => {
  it('protect every collection the kit writes', () => {
    expect([...PROTECTED_COLLECTIONS].sort()).toEqual(
      [REWARDS_COLLECTION, CLAIMS_COLLECTION, RESULTS_COLLECTION, RETRY_COLLECTION, RATE_LIMIT_COLLECTION, DAILY_COLLECTION, DEV_COLLECTION].sort(),
    );
  });

  it.each(PROTECTED_COLLECTIONS)('refuse a client write to %s and log who tried', (collection) => {
    const logger = makeLogger();
    expectRpcError(
      () => beforeWriteStorageObjects(ctx, logger, nk, { objects: [{ collection, key: 'k', value: '{}' }] }),
      Code.PERMISSION_DENIED,
      collection + ' is written by the server only',
    );
    expect(logger.lines).toEqual(['refused client write of ' + collection + ' by user u1']);
  });

  it.each(PROTECTED_COLLECTIONS)('refuse a client delete in %s', (collection) => {
    expectRpcError(
      () => beforeDeleteStorageObjects(ctx, makeLogger(), nk, { objectIds: [{ collection, key: 'k' }] }),
      Code.PERMISSION_DENIED,
      collection + ' is written by the server only',
    );
  });

  it('refuse the whole request when one object of several is protected', () => {
    const data = { objects: [{ collection: 'my_game', key: 'a', value: '{}' }, { collection: REWARDS_COLLECTION, key: 'b', value: '{}' }] };
    expectRpcError(() => beforeWriteStorageObjects(ctx, makeLogger(), nk, data), Code.PERMISSION_DENIED, REWARDS_COLLECTION + ' is written by the server only');
  });

  it("pass the game's own collections through unchanged", () => {
    const write = { objects: [{ collection: 'my_game', key: 'a', value: '{}' }, { collection: 'Season_Rewards', key: 'b', value: '{}' }] };
    expect(beforeWriteStorageObjects(ctx, makeLogger(), nk, write)).toBe(write);
    const del = { objectIds: [{ collection: 'my_game', key: 'a' }] };
    expect(beforeDeleteStorageObjects(ctx, makeLogger(), nk, del)).toBe(del);
  });

  it('pass empty and malformed requests through for Nakama to handle', () => {
    for (const data of [{}, { objects: [] }, { objects: [null] }, { objects: [{ key: 'k' }] }, null]) {
      expect(beforeWriteStorageObjects(ctx, makeLogger(), nk, data as never)).toBe(data);
    }
    for (const data of [{}, { objectIds: [] }, { objectIds: [null] }, null]) {
      expect(beforeDeleteStorageObjects(ctx, makeLogger(), nk, data as never)).toBe(data);
    }
  });

  it('log a refusal without a user id', () => {
    const logger = makeLogger();
    expect(() => beforeWriteStorageObjects(makeCtx({ userId: '' }), logger, nk, { objects: [{ collection: DAILY_COLLECTION, key: 'state', value: '{}' }] })).toThrow();
    expect(logger.lines).toEqual(['refused client write of daily by user (none)']);
  });
});

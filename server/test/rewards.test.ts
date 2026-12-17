import { getConfig } from '../src/config';
import { competitionRanks, REWARD_ID_PATTERN, rewardFor, rewardKey, payoutFor, payoutTable } from '../src/rewards';

const config = getConfig();

describe('rewardFor (T8 tier lookup)', () => {
  it.each([
    [1, 500], [2, 300], [3, 300], [4, 150], [10, 150], [11, 75], [50, 75],
  ])('rank %p pays %p', (rank, gold) => expect(rewardFor(rank, 1, config)).toBe(gold));

  it('pays participation past the last tier when the player scored', () => {
    expect(rewardFor(51, 1, config)).toBe(25);
    expect(rewardFor(100000, 3, config)).toBe(25);
  });

  it('pays nothing past the last tier with a score of 0', () => {
    expect(rewardFor(51, 0, config)).toBe(0);
  });

  it('pays nothing past the last tier when participation is 0', () => {
    expect(rewardFor(51, 10, { ...config, rewards: { ...config.rewards, participation_gold: 0 } })).toBe(0);
  });

  it.each([0, -1])('pays nothing for invalid rank %p', (rank) => expect(rewardFor(rank, 10, config)).toBe(0));

  it('pays a tier even with score 0 (tiers are by rank)', () => {
    expect(rewardFor(1, 0, config)).toBe(500);
  });
});

describe('competitionRanks', () => {
  it.each([
    [[], []],
    [[10], [1]],
    [[10, 7, 5], [1, 2, 3]],
    [[10, 7, 7, 5], [1, 2, 2, 4]],
    [[7, 7, 7], [1, 1, 1]],
    [[9, 9, 3, 3, 1], [1, 1, 3, 3, 5]],
  ])('%j → %j', (scores, ranks) => expect(competitionRanks(scores)).toEqual(ranks));

  it('ties straddling a tier boundary get the same reward', () => {
    const ranks = competitionRanks([20, 10, 9, 9]); // ranks 1, 2, 3, 3
    expect(ranks.map((r) => rewardFor(r, 1, config))).toEqual([500, 300, 300, 300]);
    const ranks2 = competitionRanks([20, 10, 9, 8, 8]); // 4th and 5th tie at rank 4
    expect(ranks2.map((r) => rewardFor(r, 1, config))).toEqual([500, 300, 300, 150, 150]);
  });
});

describe('rewardKey and REWARD_ID_PATTERN', () => {
  it('joins leaderboard and expiry', () => expect(rewardKey('gold_season_v1', 1766361600)).toBe('gold_season_v1:1766361600'));
  it.each(['gold_season_v1:1766361600', 'a:1', 'x'.repeat(64) + ':' + '9'.repeat(12)])('accepts %s', (id) => expect(REWARD_ID_PATTERN.test(id)).toBe(true));
  it.each(['', 'gold_season_v1', ':1766361600', 'Gold:1', 'gold:12a', 'gold:' + '1'.repeat(13), 'x'.repeat(65) + ':1', 'a:1:2', ' a:1'])(
    'rejects %j',
    (id) => expect(REWARD_ID_PATTERN.test(id)).toBe(false),
  );
});

describe('payoutTable and payoutFor', () => {
  it('give the lowest score that earned each amount, highest first', () => {
    const table = payoutTable([
      { score: 10, gold: 500 },
      { score: 10, gold: 500 },
      { score: 8, gold: 300 },
      { score: 7, gold: 300 },
      { score: 3, gold: 25 },
    ]);
    expect(table).toEqual([{ min_score: 10, gold: 500 }, { min_score: 7, gold: 300 }, { min_score: 3, gold: 25 }]);
    expect([11, 10, 9, 7, 6, 3, 2, 0].map((s) => payoutFor(table, s))).toEqual([500, 500, 300, 300, 25, 25, 0, 0]);
  });

  it('do not depend on entry order', () => {
    expect(payoutTable([{ score: 3, gold: 25 }, { score: 10, gold: 500 }, { score: 4, gold: 25 }])).toEqual([{ min_score: 10, gold: 500 }, { min_score: 3, gold: 25 }]);
  });

  it('keep an amount that appears twice in two places (participation equal to a higher tier)', () => {
    const table = payoutTable([{ score: 30, gold: 500 }, { score: 20, gold: 100 }, { score: 10, gold: 500 }, { score: 5, gold: 500 }]);
    expect(table).toEqual([{ min_score: 30, gold: 500 }, { min_score: 20, gold: 100 }, { min_score: 5, gold: 500 }]);
    expect([30, 25, 20, 15, 10, 5, 4].map((s) => payoutFor(table, s))).toEqual([500, 100, 100, 500, 500, 500, 0]);
  });

  it('pay nothing for an empty season', () => {
    expect(payoutTable([])).toEqual([]);
    expect(payoutFor([], 100)).toBe(0);
  });
});

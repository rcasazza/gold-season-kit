import { KitConfig } from './config';

export const SYSTEM_USER_ID = '00000000-0000-0000-0000-000000000000';
export const RESULTS_COLLECTION = 'season_results';
export const REWARDS_COLLECTION = 'season_rewards';
export const CLAIMS_COLLECTION = 'season_claims';
export const REWARD_ID_PATTERN = /^[a-z0-9_]{1,64}:[0-9]{1,12}$/;
export const SNAPSHOT_SIZE = 100;

// The id of a season period's reward, result snapshot and claim: "<leaderboard_id>:<expiry>".
export function rewardKey(leaderboardId: string, expiry: number): string {
  return leaderboardId + ':' + expiry;
}

// Gold for a final rank: the first tier covering the rank, else the participation reward
// for anyone who scored, else nothing.
export function rewardFor(rank: number, score: number, config: KitConfig): number {
  if (rank < 1) {
    return 0;
  }
  const tiers = config.rewards.tiers;
  for (let i = 0; i < tiers.length; i++) {
    if (rank <= tiers[i].max_rank) {
      return tiers[i].gold;
    }
  }
  return score > 0 ? config.rewards.participation_gold : 0;
}

// Competition ranking ("1224") for scores sorted highest first: equal scores share a rank,
// which is 1 + the number of strictly higher scores. Ties therefore always get the same tier.
export function competitionRanks(scoresDescending: number[]): number[] {
  const ranks: number[] = [];
  for (let i = 0; i < scoresDescending.length; i++) {
    ranks.push(i > 0 && scoresDescending[i] === scoresDescending[i - 1] ? ranks[i - 1] : i + 1);
  }
  return ranks;
}

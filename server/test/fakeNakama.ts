// In-memory stand-in for the nk calls the module uses. Behaviors follow Nakama v3.43.0:
// - storageWrite with a version that does not match, or "*" on an existing object, throws
//   "...Storage write rejected - version check failed."
// - leaderboardCreate on an existing id does nothing.
// - leaderboardsGetId reports sortOrder as a number and operator as a lowercase name.
// - records order: score desc, subscore desc, owner id desc; rank is 1-based (0 when
//   ranks are "warming up", controllable here).
type Obj = { value: { [k: string]: unknown }; version: string; permissionRead: number; permissionWrite: number };

export interface FakeBoard {
  id: string;
  authoritative: boolean;
  sortOrder: string;
  operator: string;
  cron: string | null;
  metadata: { [k: string]: unknown };
  enableRank: boolean;
  prevReset?: number;
  nextReset?: number;
  records: Map<string, { ownerId: string; username: string; score: number; subscore: number }>;
}

export class FakeNakama {
  storage = new Map<string, Obj>();
  boards = new Map<string, FakeBoard>();
  versionCounter = 0;
  ranksWarm = true;
  periodEnd = 1766361600;
  periodStart = 1765756800;
  storageWriteError: Error | null = null;
  calls: string[] = [];

  private sk(collection: string, key: string, userId: string) {
    return collection + '/' + key + '/' + userId;
  }

  storageRead(reqs: nkruntime.StorageReadRequest[]): nkruntime.StorageObject[] {
    this.calls.push('storageRead');
    const out: nkruntime.StorageObject[] = [];
    for (const r of reqs) {
      const o = this.storage.get(this.sk(r.collection, r.key, r.userId));
      if (o) {
        out.push({ ...r, value: JSON.parse(JSON.stringify(o.value)), version: o.version, permissionRead: o.permissionRead as 0, permissionWrite: o.permissionWrite as 0, createTime: 0, updateTime: 0 });
      }
    }
    return out;
  }

  storageWrite(reqs: nkruntime.StorageWriteRequest[]): nkruntime.StorageWriteAck[] {
    this.calls.push('storageWrite');
    if (this.storageWriteError) throw this.storageWriteError;
    for (const r of reqs) {
      const existing = this.storage.get(this.sk(r.collection, r.key, r.userId as string));
      if (r.version === '*' ? !!existing : r.version !== undefined && (!existing || existing.version !== r.version)) {
        throw new Error('failed to write storage objects: Storage write rejected - version check failed.');
      }
    }
    return reqs.map((r) => {
      const version = 'v' + ++this.versionCounter;
      this.storage.set(this.sk(r.collection, r.key, r.userId as string), {
        value: JSON.parse(JSON.stringify(r.value)),
        version,
        permissionRead: r.permissionRead ?? 1,
        permissionWrite: r.permissionWrite ?? 1,
      });
      return { collection: r.collection, key: r.key, userId: r.userId as string, version } as nkruntime.StorageWriteAck;
    });
  }

  leaderboardCreate(id: string, authoritative: boolean, sortOrder?: string, operator?: string, cron?: string | null, metadata?: { [k: string]: unknown } | null, enableRank?: boolean): void {
    this.calls.push('leaderboardCreate:' + id);
    if (this.boards.has(id)) return;
    this.boards.set(id, {
      id, authoritative, sortOrder: sortOrder as string, operator: operator as string, cron: cron ?? null,
      metadata: metadata ?? {}, enableRank: !!enableRank, prevReset: this.periodStart, nextReset: this.periodEnd, records: new Map(),
    });
  }

  leaderboardsGetId(ids: string[]): nkruntime.Leaderboard[] {
    const out: nkruntime.Leaderboard[] = [];
    for (const id of ids) {
      const b = this.boards.get(id);
      if (!b) continue;
      const lb: { [k: string]: unknown } = {
        id: b.id, authoritative: b.authoritative, sortOrder: b.sortOrder === 'descending' ? 1 : 0,
        operator: b.operator, metadata: b.metadata, createTime: 0,
      };
      // Nakama omits zero reset values.
      if (b.prevReset) lb.prevReset = b.prevReset;
      if (b.nextReset) lb.nextReset = b.nextReset;
      out.push(lb as unknown as nkruntime.Leaderboard);
    }
    return out;
  }

  private sorted(b: FakeBoard) {
    return [...b.records.values()].sort((x, y) => y.score - x.score || y.subscore - x.subscore || (x.ownerId < y.ownerId ? 1 : x.ownerId > y.ownerId ? -1 : 0));
  }

  private toRecord(b: FakeBoard, r: { ownerId: string; username: string; score: number; subscore: number }): nkruntime.LeaderboardRecord {
    const rank = this.ranksWarm && b.enableRank ? this.sorted(b).findIndex((x) => x.ownerId === r.ownerId) + 1 : 0;
    return { leaderboardId: b.id, ownerId: r.ownerId, username: r.username, score: r.score, subscore: r.subscore, numScore: 1, metadata: {}, createTime: 0, updateTime: 0, expiryTime: this.periodEnd, rank };
  }

  leaderboardRecordWrite(id: string, ownerId: string, username?: string, score?: number, subscore?: number, _metadata?: unknown, operator?: string): nkruntime.LeaderboardRecord {
    this.calls.push('leaderboardRecordWrite');
    const b = this.boards.get(id);
    if (!b) throw new Error('leaderboard not found');
    const prev = b.records.get(ownerId);
    const op = operator ?? b.operator;
    const add = op === 'increment';
    const rec = {
      ownerId,
      username: username ?? '',
      score: add && prev ? prev.score + (score ?? 0) : score ?? 0,
      subscore: add && prev ? prev.subscore + (subscore ?? 0) : subscore ?? 0,
    };
    b.records.set(ownerId, rec);
    return this.toRecord(b, rec);
  }

  leaderboardRecordsList(id: string, owners?: string[], limit?: number): nkruntime.LeaderboardRecordList {
    this.calls.push('leaderboardRecordsList');
    const b = this.boards.get(id);
    if (!b) throw new Error('leaderboard not found');
    const all = this.sorted(b);
    const records = all.slice(0, limit ?? 10).map((r) => this.toRecord(b, r));
    const ownerRecords = (owners ?? []).filter((o) => b.records.has(o)).map((o) => this.toRecord(b, b.records.get(o)!));
    return { records, ownerRecords };
  }

  asNk(): nkruntime.Nakama {
    return this as unknown as nkruntime.Nakama;
  }
}

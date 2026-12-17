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
  createTime: number;
  records: Map<string, Rec>;
  // Records of ended periods, by expiry.
  archive: Map<number, Map<string, Rec>>;
}

type Rec = { ownerId: string; username: string; score: number; subscore: number };

export class FakeNakama {
  storage = new Map<string, Obj>();
  boards = new Map<string, FakeBoard>();
  versionCounter = 0;
  ranksWarm = true;
  periodEnd = 1766361600;
  periodStart = 1765756800;
  storageWriteError: Error | null = null;
  calls: string[] = [];
  wallets = new Map<string, { [k: string]: number }>();
  ledger: { userId: string; changeset: { [k: string]: number }; metadata: unknown }[] = [];
  notifications: nkruntime.NotificationRequest[] = [];
  // Users whose accounts were deleted: storage and notification writes for them fail
  // the whole call, like Nakama's foreign keys.
  deletedUsers = new Set<string>();
  notificationsError: Error | null = null;
  multiUpdateError: Error | null = null;
  storageDeleteError: Error | null = null;

  sk(collection: string, key: string, userId: string) {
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
      if (r.userId && this.deletedUsers.has(r.userId)) {
        throw new Error('failed to write storage objects: violates foreign key constraint');
      }
    }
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
      createTime: this.periodStart - 3600, archive: new Map(),
    });
  }

  leaderboardsGetId(ids: string[]): nkruntime.Leaderboard[] {
    const out: nkruntime.Leaderboard[] = [];
    for (const id of ids) {
      const b = this.boards.get(id);
      if (!b) continue;
      const lb: { [k: string]: unknown } = {
        id: b.id, authoritative: b.authoritative, sortOrder: b.sortOrder === 'descending' ? 1 : 0,
        operator: b.operator, metadata: b.metadata, createTime: b.createTime,
      };
      // Nakama omits zero reset values.
      if (b.prevReset) lb.prevReset = b.prevReset;
      if (b.nextReset) lb.nextReset = b.nextReset;
      out.push(lb as unknown as nkruntime.Leaderboard);
    }
    return out;
  }

  private sorted(b: FakeBoard, records: Map<string, Rec> = b.records) {
    return [...records.values()].sort((x, y) => y.score - x.score || y.subscore - x.subscore || (x.ownerId < y.ownerId ? 1 : x.ownerId > y.ownerId ? -1 : 0));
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

  leaderboardRecordsList(id: string, owners?: string[] | null, limit?: number, cursor?: string, overrideExpiry?: number): nkruntime.LeaderboardRecordList {
    this.calls.push('leaderboardRecordsList');
    const b = this.boards.get(id);
    if (!b) throw new Error('leaderboard not found');
    const source = overrideExpiry !== undefined && overrideExpiry !== this.periodEnd ? b.archive.get(overrideExpiry) ?? new Map() : b.records;
    const all = this.sorted(b, source);
    if (!limit) return { records: [], ownerRecords: [] }; // Nakama returns nothing for limit 0
    const offset = cursor ? Number(cursor.split(':')[1]) : 0;
    if (cursor && Number(cursor.split(':')[0]) !== (overrideExpiry ?? this.periodEnd)) throw new Error('invalid cursor');
    const page = all.slice(offset, offset + limit);
    const records = page.map((r, i) => ({ ...this.toRecord(b, r), rank: this.ranksWarm ? offset + i + 1 : 0 }));
    const ownerRecords = (owners ?? []).filter((o) => source.has(o)).map((o) => this.toRecord(b, source.get(o)!));
    const out: nkruntime.LeaderboardRecordList = { records, ownerRecords };
    if (offset + limit < all.length) out.nextCursor = (overrideExpiry ?? this.periodEnd) + ':' + (offset + limit);
    return out;
  }

  // Ends the current period of every board: its records move to the archive under the
  // period's expiry, and the period times advance by `length` seconds.
  endPeriod(length = 604800): number {
    const ended = this.periodEnd;
    for (const b of this.boards.values()) {
      b.archive.set(ended, b.records);
      b.records = new Map();
      b.prevReset = ended;
      b.nextReset = ended + length;
    }
    this.periodStart = ended;
    this.periodEnd = ended + length;
    this.endedPeriods.push(ended);
    return ended;
  }

  // Ended period ends stand in for the cron's matches; before the first, weekly steps back
  // from the initial period end. Matches at or before `timestamp`.
  endedPeriods: number[] = [];
  cronPrevCalls: [string, number][] = [];
  cronPrevError: Error | null = null;
  cronPrev(cron: string, timestamp: number): number {
    this.cronPrevCalls.push([cron, timestamp]);
    if (this.cronPrevError) throw this.cronPrevError;
    const earlier = this.endedPeriods.filter((e) => e <= timestamp);
    if (earlier.length > 0) return Math.max(...earlier);
    return 1766361600 - 604800 * Math.ceil((1766361600 - timestamp) / 604800);
  }

  storageList(userId: string, collection: string, limit = 100, cursor?: string): nkruntime.StorageObjectList {
    const prefix = collection + '/';
    const keys = [...this.storage.keys()].filter((k) => k.startsWith(prefix) && k.endsWith('/' + userId)).sort();
    const offset = cursor ? Number(cursor) : 0;
    const objects = keys.slice(offset, offset + limit).map((k) => {
      const o = this.storage.get(k)!;
      const key = k.slice(prefix.length, k.length - userId.length - 1);
      return { collection, key, userId, value: JSON.parse(JSON.stringify(o.value)), version: o.version, permissionRead: o.permissionRead as 0, permissionWrite: o.permissionWrite as 0, createTime: 0, updateTime: 0 };
    });
    const out: nkruntime.StorageObjectList = { objects };
    if (offset + limit < keys.length) out.cursor = String(offset + limit);
    return out;
  }

  storageDelete(reqs: nkruntime.StorageDeleteRequest[]): void {
    this.calls.push('storageDelete');
    if (this.storageDeleteError) throw this.storageDeleteError;
    for (const d of reqs) this.storage.delete(this.sk(d.collection, d.key, d.userId));
  }

  notificationsSend(items: nkruntime.NotificationRequest[]): void {
    this.calls.push('notificationsSend');
    if (this.notificationsError) throw this.notificationsError;
    for (const n of items) {
      // Like Nakama v3.43.0: senderId, when present, must be a string (null is rejected).
      if ('senderId' in n && typeof n.senderId !== 'string') throw new TypeError("expects 'senderId' value to be a string");
      if (typeof n.persistent !== 'boolean' && n.persistent !== undefined) throw new TypeError("expects 'persistent' value to be a boolean");
      if (!n.subject) throw new TypeError("expects 'subject' value to be a non-empty string");
      if (!(n.code > 0 || (n.code <= -1000 && n.code >= -2000))) throw new TypeError('invalid notification code');
      if (this.deletedUsers.has(n.userId)) throw new Error('failed to send notifications: violates foreign key constraint');
    }
    this.notifications.push(...items.map((n) => JSON.parse(JSON.stringify(n))));
  }

  // All parts apply together or not at all, like Nakama's single transaction.
  multiUpdate(
    _accounts: unknown,
    writes: nkruntime.StorageWriteRequest[] | null,
    deletes: nkruntime.StorageDeleteRequest[] | null,
    wallets: nkruntime.WalletUpdate[] | null,
    updateLedger?: boolean,
  ): { storageWriteAcks: nkruntime.StorageWriteAck[]; walletUpdateAcks: nkruntime.WalletUpdateResult[] } {
    this.calls.push('multiUpdate');
    if (this.multiUpdateError) throw this.multiUpdateError;
    const storageBefore = new Map([...this.storage].map(([k, v]) => [k, { ...v }]));
    const walletsBefore = new Map([...this.wallets].map(([k, v]) => [k, { ...v }]));
    const ledgerLength = this.ledger.length;
    try {
      let storageWriteAcks: nkruntime.StorageWriteAck[] = [];
      try {
        storageWriteAcks = writes ? this.storageWrite(writes) : [];
      } catch (e) {
        throw new Error('error running multi update: ' + (e as Error).message.replace('failed to write storage objects: ', ''));
      }
      for (const d of deletes ?? []) {
        const k = this.sk(d.collection, d.key, d.userId);
        const existing = this.storage.get(k);
        if (!existing || (d.version !== undefined && existing.version !== d.version)) {
          throw new Error('error running multi update: Storage delete rejected - not found, version check failed, or permission denied.');
        }
        this.storage.delete(k);
      }
      const walletUpdateAcks = (wallets ?? []).map((w) => {
        const previous = { ...(this.wallets.get(w.userId) ?? {}) };
        const updated = { ...previous };
        for (const [c, n] of Object.entries(w.changeset)) updated[c] = (updated[c] ?? 0) + n;
        this.wallets.set(w.userId, updated);
        if (updateLedger) this.ledger.push({ userId: w.userId, changeset: w.changeset, metadata: w.metadata });
        return { userId: w.userId, previous, updated };
      });
      return { storageWriteAcks, walletUpdateAcks };
    } catch (e) {
      this.storage = storageBefore;
      this.wallets = walletsBefore;
      this.ledger.length = ledgerLength;
      throw e;
    }
  }

  // Every user id exists except those in deletedUsers.
  usersGetIdError: Error | null = null;
  usersGetId(ids: string[]): nkruntime.User[] {
    this.calls.push('usersGetId');
    if (this.usersGetIdError) throw this.usersGetIdError;
    return ids.filter((id) => !this.deletedUsers.has(id)).map((id) => ({ userId: id }) as nkruntime.User);
  }

  asNk(): nkruntime.Nakama {
    return this as unknown as nkruntime.Nakama;
  }
}

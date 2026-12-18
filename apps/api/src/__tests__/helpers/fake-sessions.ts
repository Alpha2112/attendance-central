/**
 * In-memory stand-in for SessionsService (auth_sessions), with the same rules:
 * a family joins only a live root of the same user; validate refuses unknown,
 * revoked, expired and other users' sessions.
 */
export interface FakeSessionRow {
  id: number;
  sid: string;
  familyId: number | null;
  userId: number;
  expiresAt: number;
  revokedAt: number | null;
  reason: string | null;
  workspace: string | null;
  mfa: boolean;
  userAgent?: string | null;
  newDevice?: boolean;
  /** Sign-in start of the row (ms); renew caps at the root's + max lifetime. */
  createdAt?: number;
}

/** Same rule as sessions.service deviceKey (versions ignored). */
const key = (ua: string | null | undefined) =>
  String(ua ?? '')
    .toLowerCase()
    .replace(/\d+([._]\d+)*/g, '')
    .replace(/\s+/g, ' ')
    .trim();

export class FakeSessions {
  public rows: FakeSessionRow[] = [];
  private next = 1;

  public async create(input: {
    userId: number;
    expiresInSeconds: number;
    familyId?: number | null;
    workspace?: string | null;
    mfa?: boolean;
    userAgent?: string | null;
    newDevice?: boolean;
  }) {
    let familyId: number | null = null;
    if (input.familyId) {
      const root = this.rows.find(
        (r) =>
          r.id === input.familyId &&
          r.userId === input.userId &&
          r.familyId === null &&
          !r.revokedAt &&
          r.expiresAt > Date.now(),
      );
      if (!root) return null;
      familyId = root.id;
    }
    const id = this.next++;
    const sid = `sid${String(id).padStart(19, '0')}`;
    this.rows.push({
      id,
      sid,
      familyId,
      userId: input.userId,
      expiresAt: Date.now() + input.expiresInSeconds * 1000,
      revokedAt: null,
      reason: null,
      workspace: input.workspace ?? null,
      mfa: !!input.mfa,
      userAgent: input.userAgent ?? null,
      newDevice: !!input.newDevice,
      createdAt: Date.now(),
    });
    return { id, sid, familyId: familyId ?? id };
  }

  /** Same rules as SessionsService.renew. */
  public async renew(sid: string, userId: number, idleSeconds: number, maxSeconds: number) {
    const live = (r?: FakeSessionRow) =>
      !!r && r.userId === userId && !r.revokedAt && r.expiresAt > Date.now();
    const row = this.rows.find((x) => x.sid === sid);
    if (!live(row)) return null;
    const root = row!.familyId ? this.rows.find((x) => x.id === row!.familyId) : row;
    const maxExpiresAt = (root?.createdAt ?? row!.createdAt ?? Date.now()) + maxSeconds * 1000;
    const expiresAt = Math.min(Date.now() + idleSeconds * 1000, maxExpiresAt);
    if (expiresAt <= Date.now()) return null;
    for (const r of [row, root]) if (live(r)) r!.expiresAt = Math.max(r!.expiresAt, expiresAt);
    return { expiresAt: new Date(expiresAt), maxExpiresAt: new Date(maxExpiresAt) };
  }

  /** A live root session for hand-made tokens in tests. */
  public seed(userId: number): string {
    const id = this.next++;
    const sid = `sid${String(id).padStart(19, '0')}`;
    this.rows.push({
      id,
      sid,
      familyId: null,
      userId,
      expiresAt: Date.now() + 3600_000,
      revokedAt: null,
      reason: null,
      workspace: null,
      mfa: false,
      createdAt: Date.now(),
    });
    return sid;
  }

  public async validate(sid: string, userId: number) {
    const r = this.rows.find((x) => x.sid === sid);
    if (!r || r.userId !== userId || r.revokedAt || r.expiresAt <= Date.now()) return null;
    return { id: r.id, sid: r.sid, familyId: r.familyId ?? r.id };
  }

  public async revokeFamily(familyId: number, userId: number, reason: string) {
    let n = 0;
    for (const r of this.rows) {
      if (r.userId === userId && !r.revokedAt && (r.id === familyId || r.familyId === familyId)) {
        r.revokedAt = Date.now();
        r.reason = reason;
        n++;
      }
    }
    return n;
  }

  public async revokeAllForUser(userId: number, reason: string, exceptFamilyId?: number | null) {
    let n = 0;
    for (const r of this.rows) {
      if (r.userId !== userId || r.revokedAt) continue;
      if (exceptFamilyId && (r.id === exceptFamilyId || r.familyId === exceptFamilyId)) continue;
      r.revokedAt = Date.now();
      r.reason = reason;
      n++;
    }
    return n;
  }

  public async deviceHistory(userId: number, userAgent: string | null) {
    const mine = this.rows.filter((r) => r.userId === userId);
    if (!mine.length) return 'first' as const;
    return mine.some((r) => key(r.userAgent) === key(userAgent))
      ? ('known' as const)
      : ('new' as const);
  }

  public async listNewDeviceSignIns(userId: number) {
    return this.rows
      .filter((r) => r.userId === userId && r.newDevice && r.familyId === null)
      .reverse()
      .map((r) => ({
        id: r.id,
        ip: null,
        userAgent: r.userAgent ?? null,
        at: new Date().toISOString(),
        active: !r.revokedAt && r.expiresAt > Date.now(),
      }));
  }

  /** Live sign-ins of a user, grouped by family (simplified listSignIns). */
  public async listSignIns(userId: number) {
    const live = this.rows.filter(
      (r) => r.userId === userId && !r.revokedAt && r.expiresAt > Date.now(),
    );
    const families = new Map<number, { id: number; workspaces: string[] }>();
    for (const r of live) {
      const fid = r.familyId ?? r.id;
      const f = families.get(fid) ?? { id: fid, workspaces: [] };
      if (r.workspace && !f.workspaces.includes(r.workspace)) f.workspaces.push(r.workspace);
      families.set(fid, f);
    }
    return [...families.values()].map((f) => ({
      ...f,
      ip: null,
      userAgent: null,
      mfa: false,
      newDevice: false,
      signedInAt: '',
      lastSeenAt: '',
      expiresAt: '',
    }));
  }

  public async purgeOldNotices() {
    return 0;
  }

  public async purgeExpired() {
    return 0;
  }

  public bySid(sid: string) {
    return this.rows.find((r) => r.sid === sid);
  }
}

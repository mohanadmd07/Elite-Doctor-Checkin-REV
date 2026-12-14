import { describe, it, expect, vi } from "vitest";
import {
  verifyDailySheetCronAuth,
  resolveCronTrigger,
  evaluateCairoTimeGuard,
  hasCronAlreadySentToday,
  recordDailySheetDispatchLog,
  getLastCronRun,
} from "../dailySheetCronGuard";

function createMockSupabase(options: {
  selectData?: any[];
  selectError?: { message: string } | null;
  insertError?: { message: string } | null;
} = {}) {
  const insertedPayloads: any[] = [];
  const limitFn = vi.fn().mockResolvedValue({
    data: options.selectData ?? [],
    error: options.selectError ?? null,
  });
  const orderFn = vi.fn().mockReturnValue({ limit: limitFn });
  const eqChain: any = {
    eq: vi.fn(),
    order: orderFn,
  };
  eqChain.eq.mockReturnValue(eqChain);

  const selectFn = vi.fn().mockReturnValue(eqChain);
  const insertFn = vi.fn().mockImplementation(async (payload: any) => {
    insertedPayloads.push(payload);
    return { error: options.insertError ?? null };
  });

  const fromFn = vi.fn().mockReturnValue({
    select: selectFn,
    insert: insertFn,
  });

  return {
    client: { from: fromFn } as any,
    fromFn,
    selectFn,
    insertFn,
    insertedPayloads,
  };
}

describe("dailySheetCronGuard", () => {
  describe("verifyDailySheetCronAuth", () => {
    it("accepts valid Bearer CRON_SECRET (with whitespace trimmed)", () => {
      const res = verifyDailySheetCronAuth(
        { authorization: "Bearer my-secret-token" },
        "  my-secret-token  "
      );
      expect(res).toEqual({ authorized: true, method: "bearer_secret" });
    });

    it("accepts x-vercel-cron: 1 header even when CRON_SECRET is set", () => {
      const res = verifyDailySheetCronAuth(
        { "x-vercel-cron": "1" },
        "my-secret-token"
      );
      expect(res).toEqual({ authorized: true, method: "x-vercel-cron" });
    });

    it("rejects with missing_header when CRON_SECRET is set and no auth header is provided", () => {
      const res = verifyDailySheetCronAuth({}, "my-secret-token");
      expect(res).toEqual({ authorized: false, reason: "missing_header" });
    });

    it("rejects with secret_mismatch when CRON_SECRET is set and wrong Bearer token is provided", () => {
      const res = verifyDailySheetCronAuth(
        { authorization: "Bearer wrong-token" },
        "my-secret-token"
      );
      expect(res).toEqual({ authorized: false, reason: "secret_mismatch" });
    });

    it("accepts Vercel's official user-agent vercel-cron/1.0 when CRON_SECRET is unset", () => {
      const res = verifyDailySheetCronAuth(
        { "user-agent": "vercel-cron/1.0" },
        undefined
      );
      expect(res).toEqual({ authorized: true, method: "vercel-cron-ua" });
    });
  });

  describe("resolveCronTrigger", () => {
    it("prefers explicit query trigger parameter", () => {
      expect(
        resolveCronTrigger({ "x-vercel-cron": "1" }, "supabase-pg-cron-failsafe")
      ).toBe("supabase-pg-cron-failsafe");
    });

    it("detects vercel-cron from x-vercel-cron header or user-agent", () => {
      expect(resolveCronTrigger({ "x-vercel-cron": "1" })).toBe("vercel-cron");
      expect(resolveCronTrigger({ "user-agent": "vercel-cron/1.0" })).toBe("vercel-cron");
    });

    it("falls back to direct when no cron headers or query trigger exist", () => {
      expect(resolveCronTrigger({})).toBe("direct");
    });
  });

  describe("evaluateCairoTimeGuard (Auto-DST 8:00 AM Africa/Cairo)", () => {
    it("skips when Cairo time is before 8:00 AM (winter UTC+2: 05:00 UTC = 07:00 Cairo)", () => {
      const winter05Utc = new Date("2026-12-14T05:00:00.000Z");
      const res = evaluateCairoTimeGuard({ now: winter05Utc, force: false });
      expect(res.skip).toBe(true);
      expect(res.reason).toBe("before_8am_cairo");
      expect(res.cairoHour).toBe(7);
      expect(res.cairoIsoDate).toBe("2026-12-14");
    });

    it("allows dispatch at 8:00 AM Cairo in winter (UTC+2: 06:00 UTC = 08:00 Cairo)", () => {
      const winter06Utc = new Date("2026-12-14T06:00:00.000Z");
      const res = evaluateCairoTimeGuard({ now: winter06Utc, force: false });
      expect(res.skip).toBe(false);
      expect(res.cairoHour).toBe(8);
    });

    it("allows dispatch at 8:00 AM Cairo in summer DST (UTC+3: 05:00 UTC = 08:00 Cairo)", () => {
      const summer05Utc = new Date("2026-07-14T05:00:00.000Z");
      const res = evaluateCairoTimeGuard({ now: summer05Utc, force: false });
      expect(res.skip).toBe(false);
      expect(res.cairoHour).toBe(8);
      expect(res.cairoIsoDate).toBe("2026-07-14");
    });

    it("bypasses the < 8:00 AM Cairo guard when force=true", () => {
      const winter05Utc = new Date("2026-12-14T05:00:00.000Z");
      const res = evaluateCairoTimeGuard({ now: winter05Utc, force: true });
      expect(res.skip).toBe(false);
      expect(res.cairoHour).toBe(7);
    });
  });

  describe("hasCronAlreadySentToday (Same-day idempotency guard)", () => {
    it("returns alreadySent=true when a sent cron log exists for today", async () => {
      const existing = {
        id: 42,
        sheet_date: "2026-12-14",
        trigger: "supabase-pg-cron",
        format: "jpeg",
        created_at: "2026-12-14T06:00:05.000Z",
      };
      const mock = createMockSupabase({ selectData: [existing] });

      const res = await hasCronAlreadySentToday(mock.client, "2026-12-14");
      expect(res.alreadySent).toBe(true);
      expect(res.existingLog).toEqual(existing);
      expect(mock.fromFn).toHaveBeenCalledWith("daily_sheet_dispatch_logs");
    });

    it("returns alreadySent=false when no prior cron send exists for today", async () => {
      const mock = createMockSupabase({ selectData: [] });
      const res = await hasCronAlreadySentToday(mock.client, "2026-12-14");
      expect(res.alreadySent).toBe(false);
    });

    it("fails open when Supabase is null or query errors", async () => {
      expect(await hasCronAlreadySentToday(null, "2026-12-14")).toEqual({
        alreadySent: false,
      });

      const mockErr = createMockSupabase({
        selectError: { message: "relation does not exist" },
      });
      expect(await hasCronAlreadySentToday(mockErr.client, "2026-12-14")).toEqual({
        alreadySent: false,
      });
    });
  });

  describe("recordDailySheetDispatchLog & getLastCronRun", () => {
    it("records dispatch logs and fails open if Supabase errors", async () => {
      const mock = createMockSupabase();
      const ok = await recordDailySheetDispatchLog(mock.client, {
        sheet_date: "2026-12-14",
        source: "cron",
        trigger: "supabase-pg-cron",
        status: "sent",
        format: "jpeg",
        total_checkins: 24,
      });
      expect(ok).toBe(true);
      expect(mock.insertedPayloads).toHaveLength(1);
      expect(mock.insertedPayloads[0]).toMatchObject({
        sheet_date: "2026-12-14",
        source: "cron",
        status: "sent",
        format: "jpeg",
        total_checkins: 24,
      });

      const mockErr = createMockSupabase({
        insertError: { message: "permission denied" },
      });
      const failedOk = await recordDailySheetDispatchLog(mockErr.client, {
        sheet_date: "2026-12-14",
        source: "manual",
        trigger: "manual-ui",
        status: "sent",
        format: "jpeg",
      });
      expect(failedOk).toBe(false);
    });

    it("returns the latest cron run for /api/whatsapp/status", async () => {
      const latest = {
        id: 99,
        sheet_date: "2026-12-14",
        source: "cron",
        trigger: "supabase-pg-cron",
        status: "sent",
        format: "jpeg",
        total_checkins: 18,
        error: null,
        created_at: "2026-12-14T06:00:08.000Z",
      };
      const mock = createMockSupabase({ selectData: [latest] });
      const res = await getLastCronRun(mock.client);
      expect(res).toEqual(latest);
    });
  });
});

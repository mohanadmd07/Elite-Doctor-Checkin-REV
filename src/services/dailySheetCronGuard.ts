import type { SupabaseClient } from "@supabase/supabase-js";

export type DispatchSource = "cron" | "manual";
export type DispatchStatus = "sent" | "skipped" | "failed";
export type DispatchFormat = "jpeg" | "excel-fallback" | "none";

export interface DispatchLogEntry {
  sheet_date: string;
  source: DispatchSource;
  trigger: string;
  status: DispatchStatus;
  format: DispatchFormat;
  total_checkins?: number | null;
  error?: string | null;
}

export interface DispatchLogRecord extends DispatchLogEntry {
  id: number;
  created_at: string;
}

export interface CronAuthResult {
  authorized: boolean;
  method?: "bearer_secret" | "x-vercel-cron" | "vercel-cron-ua" | "open";
  reason?: "missing_header" | "secret_mismatch";
}

function getHeaderValue(
  headers: Record<string, string | string[] | undefined>,
  name: string
): string {
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) {
      if (Array.isArray(v)) return (v[0] ?? "").trim();
      return (v ?? "").trim();
    }
  }
  return "";
}

/**
 * Validates cron request authentication:
 * - Accepts `x-vercel-cron: 1`
 * - Accepts `Authorization: Bearer <CRON_SECRET>` (trimmed) when CRON_SECRET is configured
 * - Accepts `User-Agent: vercel-cron/1.0` (or open access) when CRON_SECRET is unset
 * - Returns explicit rejection reason (`missing_header` vs `secret_mismatch`) on 401
 */
export function verifyDailySheetCronAuth(
  headers: Record<string, string | string[] | undefined>,
  cronSecret?: string
): CronAuthResult {
  const trimmedSecret = cronSecret?.trim() || "";
  const authHeader = getHeaderValue(headers, "authorization");
  const vercelCronHeader = getHeaderValue(headers, "x-vercel-cron");
  const userAgent = getHeaderValue(headers, "user-agent");

  if (vercelCronHeader === "1") {
    return { authorized: true, method: "x-vercel-cron" };
  }

  if (trimmedSecret) {
    if (authHeader === `Bearer ${trimmedSecret}`) {
      return { authorized: true, method: "bearer_secret" };
    }
    return {
      authorized: false,
      reason: authHeader ? "secret_mismatch" : "missing_header",
    };
  }

  if (userAgent.toLowerCase().includes("vercel-cron/1.0")) {
    return { authorized: true, method: "vercel-cron-ua" };
  }

  return { authorized: true, method: "open" };
}

export function resolveCronTrigger(
  headers: Record<string, string | string[] | undefined>,
  queryTrigger?: unknown
): string {
  if (typeof queryTrigger === "string" && queryTrigger.trim().length > 0) {
    return queryTrigger.trim();
  }
  const vercelCronHeader = getHeaderValue(headers, "x-vercel-cron");
  const userAgent = getHeaderValue(headers, "user-agent");
  if (vercelCronHeader === "1" || userAgent.toLowerCase().includes("vercel-cron/1.0")) {
    return "vercel-cron";
  }
  return "direct";
}

export function getCairoTimeInfo(now: Date = new Date()): {
  cairoHour: number;
  cairoMinute: number;
  cairoIsoDate: string;
} {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Cairo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });

  const parts = formatter.formatToParts(now);
  const getPart = (type: string) => parts.find((p) => p.type === type)?.value || "00";
  const year = getPart("year");
  const month = getPart("month");
  const day = getPart("day");
  const cairoHour = Number.parseInt(getPart("hour"), 10) % 24;
  const cairoMinute = Number.parseInt(getPart("minute"), 10);

  return {
    cairoHour,
    cairoMinute,
    cairoIsoDate: `${year}-${month}-${day}`,
  };
}

export function evaluateCairoTimeGuard(options: {
  now?: Date;
  force?: boolean;
  minHour?: number;
} = {}): {
  skip: boolean;
  reason?: "before_8am_cairo";
  cairoHour: number;
  cairoMinute: number;
  cairoIsoDate: string;
} {
  const { now = new Date(), force = false, minHour = 8 } = options;
  const { cairoHour, cairoMinute, cairoIsoDate } = getCairoTimeInfo(now);

  if (!force && cairoHour < minHour) {
    return {
      skip: true,
      reason: "before_8am_cairo",
      cairoHour,
      cairoMinute,
      cairoIsoDate,
    };
  }

  return {
    skip: false,
    cairoHour,
    cairoMinute,
    cairoIsoDate,
  };
}

export async function hasCronAlreadySentToday(
  supabase: SupabaseClient | null,
  sheetDate: string
): Promise<{ alreadySent: boolean; existingLog?: Partial<DispatchLogRecord> }> {
  if (!supabase) {
    return { alreadySent: false };
  }

  try {
    const { data, error } = await supabase
      .from("daily_sheet_dispatch_logs")
      .select("id, sheet_date, trigger, format, created_at")
      .eq("sheet_date", sheetDate)
      .eq("source", "cron")
      .eq("status", "sent")
      .order("created_at", { ascending: false })
      .limit(1);

    if (error) {
      console.warn("[DailySheetCron] Idempotency check failed (failing open):", error.message);
      return { alreadySent: false };
    }

    if (Array.isArray(data) && data.length > 0) {
      return { alreadySent: true, existingLog: data[0] as Partial<DispatchLogRecord> };
    }
  } catch (err: any) {
    console.warn("[DailySheetCron] Idempotency check threw (failing open):", err?.message || err);
  }

  return { alreadySent: false };
}

export async function recordDailySheetDispatchLog(
  supabase: SupabaseClient | null,
  entry: DispatchLogEntry
): Promise<boolean> {
  if (!supabase) {
    return false;
  }

  try {
    const { error } = await supabase.from("daily_sheet_dispatch_logs").insert({
      sheet_date: entry.sheet_date,
      source: entry.source,
      trigger: entry.trigger,
      status: entry.status,
      format: entry.format,
      total_checkins: entry.total_checkins ?? null,
      error: entry.error ?? null,
    });

    if (error) {
      console.warn("[DailySheetCron] Failed to write dispatch log (failing open):", error.message);
      return false;
    }
    return true;
  } catch (err: any) {
    console.warn("[DailySheetCron] Dispatch log insert threw (failing open):", err?.message || err);
    return false;
  }
}

export async function getLastCronRun(
  supabase: SupabaseClient | null
): Promise<DispatchLogRecord | null> {
  if (!supabase) {
    return null;
  }

  try {
    const { data, error } = await supabase
      .from("daily_sheet_dispatch_logs")
      .select("id, sheet_date, source, trigger, status, format, total_checkins, error, created_at")
      .eq("source", "cron")
      .order("created_at", { ascending: false })
      .limit(1);

    if (error) {
      console.warn("[DailySheetCron] Failed to fetch lastCronRun:", error.message);
      return null;
    }

    if (Array.isArray(data) && data.length > 0) {
      return data[0] as DispatchLogRecord;
    }
  } catch (err: any) {
    console.warn("[DailySheetCron] Failed to fetch lastCronRun:", err?.message || err);
  }

  return null;
}

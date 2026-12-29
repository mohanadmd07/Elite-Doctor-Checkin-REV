import express from "express";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.fn();
const getSupabase = vi.fn();
vi.mock("../../db/supabase.js", () => ({
  getSupabase: () => getSupabase(),
  fetchAllRowsFromSupabase: async () => []
}));

import {
  executePrayerDispatch,
  getActivePrayerWhatsAppGroupIds,
  getAllConfiguredPrayerGroups,
  getCairoDateString,
  getCairoTimeString,
  sendTestPrayerMessage
} from "../prayerService.js";
import { runGatewayBackup } from "../gatewayBackup.js";
import { prayerRouter } from "../../routes/prayerRoutes.js";

const BUZZ = "120363000000000001@g.us";
const DOCTORS = "120363000000000002@g.us";
const PRAYERS = "120363000000000003@g.us";
const realFetch = globalThis.fetch;
const greenBodies: any[] = [];

const answer = (value: { data?: unknown; error?: unknown }) => {
  const promise: any = Promise.resolve({ data: null, error: null, ...value });
  promise.abortSignal = () => promise;
  return promise;
};

/** Every table query gives the rows of its table; updates are recorded. */
const updates: any[] = [];
let selectedGroups: string[] | null = null;
const from = (table: string) => {
  const rows =
    table === "prayer_times"
      ? ["Fajr", "Dhuhr", "Asr", "Maghrib", "Isha"].map((prayer) => ({
          prayer_date: getCairoDateString(),
          prayer,
          prayer_time: prayer === "Asr" ? `${getCairoTimeString()}:00` : "99:00:00"
        }))
      : [{ status: "sending" }];
  const query: any = Promise.resolve({ data: rows, error: null });
  for (const name of ["select", "eq", "upsert"]) query[name] = () => query;
  query.update = (row: any) => (updates.push(row), query);
  query.maybeSingle = async () => ({ data: { status: "active", group_results: selectedGroups && { selectedGroups } } });
  return query;
};

const puts = () => rpc.mock.calls.filter(([name]) => name === "mailbox_put").map(([, args]) => args);

beforeEach(() => {
  greenBodies.length = 0;
  updates.length = 0;
  selectedGroups = [BUZZ, DOCTORS, PRAYERS];
  rpc.mockReset();
  rpc.mockImplementation(() => answer({ data: "id-1" }));
  getSupabase.mockReturnValue({ rpc, from });
  vi.stubEnv("PRAYER_NOTIFICATIONS_ENABLED", "true");
  vi.stubEnv("GREEN_API_SENDER_ID_INSTANCE", "7200000002");
  vi.stubEnv("GREEN_API_SENDER_API_TOKEN_INSTANCE", "test_token");
  vi.stubEnv("WHATSAPP_ELITE_BUZZ_GROUP_ID", BUZZ);
  vi.stubEnv("WHATSAPP_DOCTOR_CALL_GROUP_ID", DOCTORS);
  vi.stubEnv("WHATSAPP_PRAYER_GROUPS", `Prayers|${PRAYERS}|prayers`);
  vi.stubEnv("GATEWAY_BUZZ_GROUP", "buzz");
  vi.stubEnv("GATEWAY_DOCTOR_GROUP", "doctors");
  vi.stubEnv("GATEWAY_TEST_GROUP", "test");
  vi.stubEnv("GATEWAY_SEND", "off");
  vi.stubEnv("GATEWAY_PRAYER_SEND", "live");
  vi.stubGlobal("fetch", async (_url: string, init: any) => {
    greenBodies.push(JSON.parse(init.body));
    return { ok: true, json: async () => ({ idMessage: "green-1" }) };
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("prayer groups", () => {
  it("adds the prayers-only groups, and ignores incomplete entries", () => {
    vi.stubEnv("WHATSAPP_PRAYER_GROUPS", `Broken, |x|y, Prayers | ${PRAYERS} | prayers, No Gateway|120363000000000004`);
    expect(getAllConfiguredPrayerGroups().map(({ id, name, gatewayName }) => [id, name, gatewayName])).toEqual([
      [BUZZ, "Elite Buzz Group", "buzz"],
      [DOCTORS, "Doctor Call Group", "doctors"],
      [PRAYERS, "Prayers", "prayers"],
      ["120363000000000004@g.us", "No Gateway", ""]
    ]);
  });

  it("uses only the first 4 groups when none were chosen yet", async () => {
    vi.resetModules();
    const fresh = await import("../prayerService.js");
    selectedGroups = null;
    vi.stubEnv("WHATSAPP_PRAYER_GROUPS", [3, 4, 5].map((n) => `P${n}|12036300000000000${n}|p${n}`).join(","));
    expect(await fresh.getActivePrayerWhatsAppGroupIds()).toHaveLength(4);
  });

  it("sends to the chosen groups only", async () => {
    selectedGroups = [PRAYERS];
    expect(await getActivePrayerWhatsAppGroupIds()).toEqual([PRAYERS]);
  });
});

describe("a prayer that is due", () => {
  it("goes through the gateway once to each group", async () => {
    expect((await executePrayerDispatch()).success).toBe(true);
    expect(puts().map((put) => [put.p_group, put.p_call_id])).toEqual([
      ["buzz", `prayer:${getCairoDateString()}:Asr:${BUZZ}`],
      ["doctors", `prayer:${getCairoDateString()}:Asr:${DOCTORS}`],
      ["prayers", `prayer:${getCairoDateString()}:Asr:${PRAYERS}`]
    ]);
    expect(puts()[0].p_text).toContain("العصر");
    expect(puts()[0].p_mentions).toEqual([]);
    expect(greenBodies).toEqual([]);
    expect(updates.at(-1).status).toBe("sent");
  });

  it("uses Green API at once for a group the gateway cannot take", async () => {
    vi.stubEnv("GATEWAY_BUZZ_GROUP", "");
    rpc.mockImplementation((_name, args) => answer({ data: args.p_group === "doctors" ? null : "id-1" }));
    await executePrayerDispatch();
    expect(greenBodies.map((body) => body.chatId)).toEqual([BUZZ, DOCTORS]);
    expect(puts().map((put) => put.p_group)).toEqual(["doctors", "prayers"]);
  });

  it.each(["off", "test", ""])("stays with Green API when the switch is '%s'", async (mode) => {
    vi.stubEnv("GATEWAY_PRAYER_SEND", mode);
    vi.stubEnv("GATEWAY_SEND", "live");
    await executePrayerDispatch();
    expect(puts()).toEqual([]);
    // Not the prayers-only group: Green API's free plan reaches 3 chats a month, and the doctors need theirs.
    expect(greenBodies.map((body) => body.chatId)).toEqual([BUZZ, DOCTORS]);
  });

  it("never uses Green API for a prayers-only group, and says it failed", async () => {
    selectedGroups = [PRAYERS];
    rpc.mockImplementation(() => answer({ data: null }));
    await executePrayerDispatch();
    expect(greenBodies).toEqual([]);
    expect(updates.at(-1)).toMatchObject({ status: "failed", error: expect.stringContaining("gateway") });
  });
});

describe("the test button", () => {
  it("in test mode reaches only the test group", async () => {
    vi.stubEnv("GATEWAY_PRAYER_SEND", "test");
    expect(await sendTestPrayerMessage({ chatId: DOCTORS })).toMatchObject({ success: true, chatId: "test" });
    expect(puts().map((put) => put.p_group)).toEqual(["test"]);
    rpc.mockImplementation(() => answer({ data: null }));
    expect(await sendTestPrayerMessage({ chatId: DOCTORS })).toMatchObject({
      success: false,
      error: "The WhatsApp gateway is not ready."
    });
    expect(greenBodies).toEqual([]);
  });

  it("in live mode reaches the group it was pressed for", async () => {
    await sendTestPrayerMessage({ chatId: PRAYERS });
    expect(puts()[0]).toMatchObject({ p_group: "prayers", p_text: expect.stringContaining("[TEST]") });
    expect(puts()[0].p_call_id).toMatch(/^prayer-test:/);
  });
});

describe("the backup", () => {
  const overdue = { id: "a1", call_id: `prayer:2026-12-28:Asr:${PRAYERS}`, group_alias: "prayers", body: "🕌", mentions: [] };
  const taking = (rows: unknown[]) =>
    rpc.mockImplementation((name: string) => answer({ data: name === "mailbox_take_backup" ? rows : null }));

  it("sends an unconfirmed prayer to its own group, but not to a prayers-only group", async () => {
    taking([overdue, { ...overdue, id: "a2", call_id: `prayer:2026-12-28:Asr:${DOCTORS}`, group_alias: "doctors" }]);
    expect(await runGatewayBackup()).toEqual({ due: 2, sent: 1, failed: 0 });
    expect(greenBodies.map((body) => body.chatId)).toEqual([DOCTORS]);
    expect(rpc).toHaveBeenCalledWith("mailbox_backup_done", { p_id: "a1" });
  });

  it("does not repeat a trial", async () => {
    taking([{ ...overdue, call_id: "prayer-test:29000000:test", group_alias: "test" }]);
    expect(await runGatewayBackup()).toEqual({ due: 1, sent: 0, failed: 0 });
    expect(greenBodies).toEqual([]);
  });
});

describe("what the endpoints accept", () => {
  const post = async (path: string, body: object) => {
    const app = express().use(express.json()).use(prayerRouter);
    const server = app.listen(0);
    try {
      const { port } = server.address() as AddressInfo;
      const res = await realFetch(`http://127.0.0.1:${port}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      });
      return { status: res.status, body: await res.json() };
    } finally {
      server.close();
    }
  };

  it.each([
    [{ prayer: "Free text from a stranger" }],
    [{ prayer: ["Asr"] }],
    [{ time: "25:00" }],
    [{ time: "12:00 hello" }],
    [{ chatId: "201000000001@c.us" }]
  ])("refuses the test %j", async (body) => {
    expect((await post("/test", body)).status).toBe(400);
    expect(puts()).toEqual([]);
    expect(greenBodies).toEqual([]);
  });

  it("accepts a real prayer, time and group", async () => {
    expect((await post("/test", { prayer: "Asr", time: "15:05", chatId: PRAYERS })).status).toBe(200);
    expect((await post("/test", {})).status).toBe(200);
  });

  it("refuses a fifth group", async () => {
    const answer = await post("/groups", { selectedGroups: ["1", "2", "3", "4", "5"] });
    expect(answer.status).toBe(400);
    expect(answer.body.error).toContain("4 groups");
    expect((await post("/groups", { selectedGroups: ["1", "2", "3", "4"] })).status).toBe(200);
  });
});

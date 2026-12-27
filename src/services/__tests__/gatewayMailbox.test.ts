import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.fn();
const getSupabase = vi.fn();
vi.mock("../../db/supabase.js", () => ({
  getSupabase: () => getSupabase(),
  fetchAllRowsFromSupabase: async () => []
}));

import { toGatewayMessage, toPlainMessage } from "../gatewayMailbox.js";
import { sendDoctorAlert } from "../doctorCallDispatcher.js";
import { runGatewayBackup } from "../gatewayBackup.js";

const DOCTORS = "120363000000000001@g.us";
const alert = { chatId: DOCTORS, message: "Dr. @201000000001 *A*", callId: "call_1" };
const greenBodies: any[] = [];
let greenOk = true;

/** A Supabase answer that can also be given a timeout, like the real client's. */
const answer = (value: { data?: unknown; error?: unknown }) => {
  const promise: any = Promise.resolve({ data: null, error: null, ...value });
  promise.abortSignal = () => promise;
  return promise;
};

beforeEach(() => {
  greenBodies.length = 0;
  greenOk = true;
  rpc.mockReset();
  getSupabase.mockReturnValue({ rpc });
  vi.stubEnv("GREEN_API_SENDER_ID_INSTANCE", "7200000002");
  vi.stubEnv("GREEN_API_SENDER_API_TOKEN_INSTANCE", "test_token");
  vi.stubEnv("WHATSAPP_DOCTOR_CALL_GROUP_ID", DOCTORS);
  vi.stubEnv("GATEWAY_SEND", "live");
  vi.stubEnv("GATEWAY_DOCTOR_GROUP", "doctors");
  vi.stubEnv("GATEWAY_TEST_GROUP", "test");
  vi.stubGlobal("fetch", async (_url: string, init: any) => {
    greenBodies.push(JSON.parse(init.body));
    return { ok: greenOk, json: async () => (greenOk ? { idMessage: "green-1" } : { error: "down" }) };
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("mentions", () => {
  it("turns numbers into mentions, the same person once", () => {
    expect(toGatewayMessage("Dr. @201000000001 & @201000000002, again @201000000001")).toEqual({
      text: "Dr. {1} & {2}, again {1}",
      mentions: ["+201000000001", "+201000000002"]
    });
  });

  it("mentions at most five people and leaves the rest as text", () => {
    const { text, mentions } = toGatewayMessage([1, 2, 3, 4, 5, 6].map((n) => `@20100000000${n}`).join(" "));
    expect(mentions).toHaveLength(5);
    expect(text).toBe("{1} {2} {3} {4} {5} @201000000006");
  });

  it("does not let typed braces pass for a mention, or an email for a number", () => {
    expect(toGatewayMessage("bed {1} @201000000001 a@2010000000011x")).toEqual({
      text: "bed (1) {1} a@2010000000011x",
      mentions: ["+201000000001"]
    });
  });

  it("gives back the original numbers for the backup", () => {
    expect(toPlainMessage("Dr. {1} & {2} {3}", ["+201000000001", "+201000000002"])).toBe(
      "Dr. @201000000001 & @201000000002 {3}"
    );
  });
});

describe("sending a doctor alert", () => {
  it("hands it to the gateway and leaves Green API alone", async () => {
    rpc.mockReturnValue(answer({ data: "alert-1" }));
    expect(await sendDoctorAlert(alert)).toEqual({ success: true, idMessage: "gateway:alert-1" });
    expect(rpc).toHaveBeenCalledWith("mailbox_put", {
      p_call_id: "call_1",
      p_group: "doctors",
      p_text: "Dr. {1} *A*",
      p_mentions: ["+201000000001"]
    });
    expect(greenBodies).toEqual([]);
  });

  it.each([
    ["the phone is not ready", () => rpc.mockReturnValue(answer({ data: null }))],
    ["Supabase answers with an error", () => rpc.mockReturnValue(answer({ error: { message: "denied" } }))],
    ["Supabase cannot be reached", () => rpc.mockImplementation(() => { throw new Error("offline"); })],
    ["Supabase is not configured", () => getSupabase.mockReturnValue(null)],
    ["the group name is missing", () => vi.stubEnv("GATEWAY_DOCTOR_GROUP", "")]
  ])("uses Green API at once when %s", async (_name, arrange) => {
    arrange();
    expect(await sendDoctorAlert(alert)).toEqual({ success: true, idMessage: "green-1" });
    expect(greenBodies).toEqual([{ chatId: DOCTORS, message: alert.message }]);
  });

  it.each(["off", "", "test", "LIVE "])("mode %j sends real alerts to the right place", async (mode) => {
    vi.stubEnv("GATEWAY_SEND", mode);
    rpc.mockReturnValue(answer({ data: "alert-1" }));
    await sendDoctorAlert(alert);
    expect(greenBodies).toHaveLength(mode === "LIVE " ? 0 : 1);
  });

  it("in test mode the test button goes only to the test group, never to the doctors", async () => {
    vi.stubEnv("GATEWAY_SEND", "test");
    rpc.mockReturnValue(answer({ data: "alert-1" }));
    expect((await sendDoctorAlert({ ...alert, isTest: true })).success).toBe(true);
    expect(rpc.mock.calls[0][1].p_group).toBe("test");
    rpc.mockReturnValue(answer({ data: null }));
    const failed = await sendDoctorAlert({ ...alert, isTest: true });
    expect(failed.success).toBe(false);
    expect(failed.error).toMatch(/not ready/);
    expect(greenBodies).toEqual([]);
  });
});

describe("the backup", () => {
  const overdue = { id: "a1", call_id: "call_1", group_alias: "doctors", body: "Dr. {1}", mentions: ["+201000000001"] };
  const taking = (rows: unknown[]) =>
    rpc.mockImplementation((name: string) => answer({ data: name === "mailbox_take_backup" ? rows : null }));

  it("sends overdue alerts through Green API and marks them done", async () => {
    taking([overdue]);
    expect(await runGatewayBackup()).toEqual({ due: 1, sent: 1, failed: 0 });
    expect(greenBodies).toEqual([{ chatId: DOCTORS, message: "Dr. @201000000001" }]);
    expect(rpc).toHaveBeenCalledWith("mailbox_backup_done", { p_id: "a1" });
  });

  it("does not mark an alert done when Green API fails, so it is tried again", async () => {
    greenOk = false;
    taking([overdue]);
    expect(await runGatewayBackup()).toEqual({ due: 1, sent: 0, failed: 1 });
    expect(rpc).not.toHaveBeenCalledWith("mailbox_backup_done", expect.anything());
  });

  it.each([
    [false, "dispatched", "failed"],
    [true, "failed", "dispatched"]
  ])("corrects the call's status (Green API works: %s)", async (works, before, after) => {
    greenOk = works;
    taking([{ ...overdue, call_id: "call_1#1700000000000" }]);
    const upsert = vi.fn(async (_row: any) => ({ error: null }));
    const eq = vi.fn(() => ({ maybeSingle: async () => row, single: async () => row }));
    const row = { data: { id: "call_1", status: before, created_at: new Date().toISOString() }, error: null };
    getSupabase.mockReturnValue({ rpc, from: () => ({ select: () => ({ eq }), upsert }) });
    await runGatewayBackup();
    expect(eq).toHaveBeenCalledWith("id", "call_1");
    expect(upsert.mock.calls[0][0]).toMatchObject({ id: "call_1", status: after });
  });

  it("never forwards an alert meant for another group to the doctors", async () => {
    taking([{ ...overdue, group_alias: "test" }]);
    expect(await runGatewayBackup()).toEqual({ due: 1, sent: 0, failed: 0 });
    expect(greenBodies).toEqual([]);
    expect(rpc).toHaveBeenCalledWith("mailbox_backup_done", { p_id: "a1" });
  });

  it("still works after the gateway is switched off", async () => {
    vi.stubEnv("GATEWAY_SEND", "off");
    taking([overdue]);
    expect((await runGatewayBackup()).sent).toBe(1);
  });

  it("says so when the mailbox cannot be read", async () => {
    rpc.mockReturnValue(answer({ error: { message: "denied" } }));
    await expect(runGatewayBackup()).rejects.toThrow("denied");
  });
});

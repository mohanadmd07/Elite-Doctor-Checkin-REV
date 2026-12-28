/**
 * Hands doctor alerts to the hospital's own WhatsApp gateway, whose mentions ring the doctor's phone.
 * The gateway cannot be called from outside, so alerts wait in a private Supabase mailbox that it collects from.
 * The mailbox and its SQL belong to the gateway project.
 */

import { getSupabase } from "../db/supabase.js";

/** The gateway accepts no more in one message. */
const MAX_MENTIONS = 5;
const TIMEOUT_MS = 5000;

/** "off": Green API only. "test": only the test button uses the gateway. "live": all doctor alerts do. */
export const getGatewayMode = () => parseMode(process.env.GATEWAY_SEND);
/** The same for prayer messages. */
export const getGatewayPrayerMode = () => parseMode(process.env.GATEWAY_PRAYER_SEND);

function parseMode(value: string | undefined): "off" | "test" | "live" {
  const mode = value?.trim().toLowerCase();
  return mode === "test" || mode === "live" ? mode : "off";
}

export const getGatewayDoctorGroup = () => process.env.GATEWAY_DOCTOR_GROUP?.trim() || "";
export const getGatewayTestGroup = () => process.env.GATEWAY_TEST_GROUP?.trim() || "";

/** "Dr. @201234567890" becomes "Dr. {1}" plus the number, which the gateway turns into a real mention. */
export function toGatewayMessage(message: string): { text: string; mentions: string[] } {
  const mentions: string[] = [];
  const text = message
    .replace(/\{([1-9])\}/g, "($1)")
    .replace(/(?<!\w)@(\d{8,15})(?!\w)/g, (original, digits: string) => {
      const number = `+${digits}`;
      if (!mentions.includes(number)) {
        if (mentions.length === MAX_MENTIONS) return original;
        mentions.push(number);
      }
      return `{${mentions.indexOf(number) + 1}}`;
    });
  return { text, mentions };
}

/** The reverse, for sending the same alert through Green API. */
export function toPlainMessage(text: string, mentions: string[]): string {
  return text.replace(/\{([1-9])\}/g, (original, n: string) => mentions[Number(n) - 1]?.replace("+", "@") ?? original);
}

/** Returns the alert's ID, or null when the gateway cannot take it now. Never throws. */
export async function putInGatewayMailbox(params: {
  callId: string;
  group: string;
  message: string;
}): Promise<string | null> {
  try {
    const supabase = getSupabase();
    if (!supabase || !params.group) {
      console.warn("[Gateway] Supabase or the gateway's group name is not configured");
      return null;
    }
    const { text, mentions } = toGatewayMessage(params.message);
    const { data, error } = await supabase
      .rpc("mailbox_put", { p_call_id: params.callId, p_group: params.group, p_text: text, p_mentions: mentions })
      .abortSignal(AbortSignal.timeout(TIMEOUT_MS));
    if (error) throw new Error(error.message);
    return data ?? null;
  } catch (err: any) {
    console.warn("[Gateway] Mailbox could not be used:", err?.message || err);
    return null;
  }
}

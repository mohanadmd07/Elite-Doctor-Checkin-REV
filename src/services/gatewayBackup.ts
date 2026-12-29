/** Sends alerts through Green API when the gateway did not confirm them in time. */

import { getSupabase } from "../db/supabase.js";
import {
  getDoctorCallRecordById,
  getDoctorCallTargetGroupId,
  saveDoctorCallRecord,
  sendGreenApiTextMessage
} from "./doctorCallDispatcher.js";
import { getGatewayDoctorGroup, toPlainMessage } from "./gatewayMailbox.js";
import { isPrayersOnlyGroup } from "./prayerService.js";

interface OverdueAlert {
  id: string;
  call_id: string;
  group_alias: string;
  body: string;
  mentions: string[];
}

/** Safe to call at any time by anyone: the database hands out only alerts that are due, each to one caller. */
export async function runGatewayBackup(): Promise<{ due: number; sent: number; failed: number }> {
  const supabase = getSupabase();
  if (!supabase) throw new Error("Supabase is not configured");
  const { data, error } = await supabase.rpc("mailbox_take_backup");
  if (error) throw new Error(error.message);
  const alerts: OverdueAlert[] = data ?? [];

  let sent = 0;
  let failed = 0;
  for (const alert of alerts) {
    const prayerChatId = getPrayerChatId(alert.call_id);
    if (prayerChatId && isPrayersOnlyGroup(prayerChatId)) {
      console.error(`[Gateway] ${alert.call_id} was not confirmed, and its group has no backup`);
    } else if (prayerChatId || alert.group_alias === getGatewayDoctorGroup()) {
      const result = await sendGreenApiTextMessage({
        chatId: prayerChatId ?? getDoctorCallTargetGroupId(),
        message: toPlainMessage(alert.body, alert.mentions)
      });
      if (!prayerChatId) await updateCallStatus(alert.call_id, result.success ? "dispatched" : "failed");
      if (!result.success) {
        // Left open, so the next run tries again.
        console.error(`[Gateway] Backup failed for ${alert.call_id}: ${result.error}`);
        failed++;
        continue;
      }
      sent++;
    }
    const { error: doneError } = await supabase.rpc("mailbox_backup_done", { p_id: alert.id });
    if (doneError) console.error(`[Gateway] Backup of ${alert.call_id} could not be marked done: ${doneError.message}`);
  }
  return { due: alerts.length, sent, failed };
}

/** Prayer messages carry their WhatsApp group: "prayer:<date>:<prayer>:<WhatsApp ID>". */
const getPrayerChatId = (callId: string) => callId.match(/^prayer:.*:([^:]+@g\.us)$/)?.[1];

async function updateCallStatus(callId: string, status: "dispatched" | "failed"): Promise<void> {
  try {
    // A re-dispatch adds "#<time>" to the call's own ID.
    const record = await getDoctorCallRecordById(callId.split("#")[0]);
    if (record && record.status !== status) await saveDoctorCallRecord({ ...record, status });
  } catch (err: any) {
    console.error(`[Gateway] Status of ${callId} could not be saved:`, err?.message || err);
  }
}

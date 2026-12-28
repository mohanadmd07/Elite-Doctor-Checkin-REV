# Gateway Prayers Implementation Plan

**Goal:** Send prayer messages through the WhatsApp gateway, with Green API as backup.

**Architecture:** `prayerService.ts` puts each group's message in the existing mailbox (`mailbox_put`). The mailbox ID `prayer:<date>:<prayer>:<WhatsApp ID>` prevents repeats and tells `gatewayBackup.ts` where to send. No SQL and no phone change.

**Tech Stack:** Express, TypeScript, Supabase, Vitest, React.

**Spec:** `docs/superpowers/specs/2026-12-28-gateway-prayers-design.md`

## Global Constraints
- The repository is public: no real group IDs, numbers or secrets.
- Doctor alerts must behave exactly as before.
- Tests rewrite `data/doctor_calls.json` and `data/webhook_audit_logs.json`: run `git restore data` after each run.

## Review Focus
- An incomplete entry in `WHATSAPP_PRAYER_GROUPS` is ignored, and the other groups still work.
- A prayer the gateway did not confirm goes to its own group, never to the doctors' group.
- A trial never reaches a real group, also when the gateway is not ready.
- One group failing does not stop the others.
- More than 4 configured groups with nothing saved yet: only the first 4 are used.

## Tasks
- [x] **1. Switch and groups.** `getGatewayPrayerMode()` in `gatewayMailbox.ts`; `PrayerGroupConfig.gatewayName` and `WHATSAPP_PRAYER_GROUPS` in `getAllConfiguredPrayerGroups()`.
- [x] **2. Sending.** `sendPrayerMessage({ chatId, message, callId, isTest })` in `prayerService.ts`, used by the dispatch and the test button.
- [x] **3. Backup.** `runGatewayBackup()` sends a `prayer:` message to the WhatsApp ID in its mailbox ID.
- [x] **4. Limits.** `MAX_PRAYER_GROUPS = 4`: `POST /groups` answers 400 above it. `POST /test` answers 400 for an unknown prayer, time or group.
- [x] **5. Admin screen.** Refuses a fifth tick with a reason, and names the group a test really went to.
- [x] **6. Settings and guide.** `.env.example` and `docs/prayer-scheduling.md`.

Each task: failing test first, then code, then `npx vitest run` and `npx tsc --noEmit`.

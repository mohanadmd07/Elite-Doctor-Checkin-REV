# Prayer messages through the WhatsApp gateway

Approved in chat on 2026-12-28.

## Intent
Prayer messages go out through the hospital's own gateway, the way doctor alerts already do, with Green API as backup. Prayers can also go to groups that never receive doctor alerts.

## Approaches
1. **Reuse the doctor-alert mailbox (chosen).** Least new code. Keeps the admin screen, the pause button and the backup.
2. Schedule prayers on the phone. Works without Vercel, but duplicates the times, settings and pause button, and has no backup when the phone is off.

## Behavior
- `GATEWAY_PRAYER_SEND` is `off` (default), `test` or `live`. It is separate from `GATEWAY_SEND`, which stays for doctor alerts.
  - `off`: everything through Green API, as before.
  - `test`: only the test button uses the gateway, and only to `GATEWAY_TEST_GROUP`. It never falls back to a real group.
  - `live`: each ticked group gets the message through the gateway. A group without a gateway name uses Green API.
- `WHATSAPP_PRAYER_GROUPS` lists prayers-only groups as `Name|WhatsApp ID|gateway name`, separated by commas.
- `GATEWAY_BUZZ_GROUP` is the gateway name of the Elite Buzz group. Doctor Call uses `GATEWAY_DOCTOR_GROUP`.
- Each prayer goes once to each group. When the gateway is not ready, Green API sends at once. When it does not confirm within 60 seconds, the existing backup sends to that same group.
- At most 4 groups can be ticked. The gateway sends urgent messages about 7 seconds apart and gives up after 40 seconds.
- The test button accepts only the five prayer names, a real time and a configured group. In `live`, it sends at most one message per group per minute.

## Not included
- A login check on the prayer endpoints. The app has none, and its admin screen calls them.
- More than 4 groups. That needs doctor calls to overtake prayers in the mailbox, and a longer expiry.
- Confirmed delivery on the admin screen. "Sent" means handed over.

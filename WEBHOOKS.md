# Webhooks for the Telemed dashboard

Researched Dec 18, 2026 from the official Close and HighLevel (GHL) docs. Facts marked **(unverified)** were not found in the docs and must be tested before relying on them.

## Why webhooks

Today `/api/sync/all` pulls Close and GHL every 30 minutes (batched, cursor based). Webhooks make the dashboard near real time. They do **not** replace the pull sync: webhooks can be missed or arrive out of order, so the scheduled sync stays as the safety net and repairs anything a webhook dropped.

Rule for every handler: verify the signature, answer 2xx fast, store the event, process idempotently, never trust order.

## Summary: what to subscribe to

| # | Source | Event | Why we need it | Writes to |
|---|---|---|---|---|
| C1 | Close | `activity.custom_activity` created, updated, deleted | Every sales form (01 to 12): applications, outcomes, offers, contracts, deals, cash | `activities` (+ `leads` funnel, score, UTM from 01) |
| C2 | Close | `lead` created, updated, deleted, merged | New leads, status, name, e-mail, phone. Merged leads must move their activities | `leads` (`activities.close_lead_id` on merge) |
| C3 | Close | `contact` updated (optional) | Phone or e-mail change, needed for the phone match in Speed to Lead | `leads.phone`, `leads.email` |
| C4 | Close | `activity.call` created, completed (optional) | Only if the team starts logging calls in Close. Today there are 0 | `calls` |
| C5 | Close | `custom_activity_type` updated (optional) | A field was added or renamed, so our field map must refresh | refresh field map |
| G1 | GHL | `AppointmentCreate`, `AppointmentUpdate`, `AppointmentDelete` | Bookings, status (showed, noshow, cancelled), assigned setter or closer, reschedules | `ghl_appointments` |
| G2 | GHL | `RecordCreate` (custom object `calls`) | Dialer calls: dials, connection rate, speed to lead | `ghl_calls` |
| G3 | GHL | `ContactUpdate`, `ContactCreate` (optional) | Only if we later keep GHL contacts (name, phone) locally | `leads.ghl_contact_id` |
| G4 | GHL | `UserCreate`, `UserUpdate` (optional) | New setters or closers appear with their name | `ghl_users` |

Not needed for the metrics in the metrics document: GHL opportunity, note, task, invoice, conversation events, and Close opportunity, task, email, SMS, note events.

---

## 1. Close webhooks

Docs: `developer.close.com/topics/webhooks`, `/api/resources/webhooks/create`, `/update`, `/webhook-filters`, `/api/resources/events/list-of-event-types`.

### Create a subscription

`POST https://api.close.com/api/v1/webhook/` (Basic auth, API key as username and empty password, or Bearer).

```json
{
  "url": "https://<app-domain>/api/webhooks/close",
  "events": [
    { "object_type": "activity.custom_activity", "action": "created" },
    { "object_type": "activity.custom_activity", "action": "updated" },
    { "object_type": "activity.custom_activity", "action": "deleted" },
    { "object_type": "lead", "action": "created" },
    { "object_type": "lead", "action": "updated" },
    { "object_type": "lead", "action": "deleted" },
    { "object_type": "lead", "action": "merged" }
  ]
}
```

- `events[]` items: `object_type`, `action`, optional `extra_filter`. `verify_ssl` defaults to true (keep it).
- The response contains `id` (`whsub_...`) and **`signature_key`** (hex). It is shown at creation, so store it as `CLOSE_WEBHOOK_SIGNATURE_KEY` right away.
- Pause or activate with `PUT /api/v1/webhook/{id}/` and `{"status": "active"}`.
- Limit: 40 subscriptions per organization. Admins manage all, other users only their own.
- Filtering to specific custom activity types with `extra_filter` is **(unverified)**. The documented pattern is `field_accessor` plus `equals` on `data` fields. Simplest path: subscribe to all custom activities and ignore unknown `custom_activity_type_id` in the handler.

### Delivery payload

```json
{ "subscription_id": "whsub_...", "event": {
  "id": "ev_...", "object_type": "activity.custom_activity", "action": "created",
  "object_id": "acti_...", "lead_id": "lead_...", "user_id": "user_...",
  "date_created": "...", "date_updated": "...",
  "data": { "...": "object as the API returns it" },
  "previous_data": { "...": "old values of changed fields" },
  "changed_fields": ["..."], "meta": { } } }
```

- `data` is null on delete. On delete, `previous_data` holds all attributes.
- For custom activities, `data` has `custom_activity_type_id` and the field values keyed by field id, the same shape as the REST API that `lib/sync-close.ts` already parses. Reuse that mapping function.
- Per-record custom field value changes on leads arrive as `lead.updated`. The `custom_fields.*` events are about field definitions, not values.
- The old value of a lead status change is documented as `previous_attributes` in one place and `previous_data` in another **(unverified, check a real payload)**.

### Signature verification

Headers: `close-sig-hash` and `close-sig-timestamp`.
`hash = HMAC_SHA256(key = hex-decoded signature_key, message = timestamp + rawBody)`, hex digest, constant time compare. Use the raw body, before JSON parsing. Reject if the timestamp is far from now (suggested: 5 minutes).

```ts
import { createHmac, timingSafeEqual } from "crypto";
const ok = (raw: string, ts: string, sig: string, keyHex: string) => {
  const mine = createHmac("sha256", Buffer.from(keyHex, "hex")).update(ts + raw).digest("hex");
  return mine.length === sig.length && timingSafeEqual(Buffer.from(mine), Buffer.from(sig));
};
```

### Delivery behavior

| Item | Behavior |
|---|---|
| Success | any 2xx within 15 s, connection within 5 s |
| Retries | exponential backoff, up to every 20 min, for up to 72 hours |
| Ordering | **not guaranteed** |
| Duplicates | not documented. Dedupe on `event.id` |
| Update/delete delay | fired after a short consolidation delay, so multiple edits can merge into one event |
| Auto-pause | backlog reaches 100,000 events, or every delivery fails for 3 days. Admins get an e-mail. Re-activate with the PUT above |
| Non-admin privacy | `data`/`previous_data` only for events younger than 1 hour (not relevant when an admin key is used) |

### Backfill and repair: Event Log

`GET https://api.close.com/api/v1/event/` (30 days of history).
Filters: `object_type`, `action`, `lead_id`, `object_id`, `user_id`, `request_id`, `date_updated__gt/gte/lt/lte`. Only some combinations are allowed (for example `object_type` + `action`, or `lead_id` + `object_type`). Pagination uses `_cursor` and `_limit` (max 50, no `_skip`), newest first. Use it to replay events after downtime longer than the webhook retry window. For anything older than 30 days, use the normal REST sync (`/api/sync/close?full=1`).

---

## 2. GHL webhooks

Docs: `marketplace.gohighlevel.com/docs/webhook/WebhookIntegrationGuide` and the per-event pages.

### Two ways to receive GHL events

| | A. Marketplace app webhook | B. Workflow "Webhook" action |
|---|---|---|
| Setup | Create an OAuth app in the developer dashboard, **Advanced settings > Webhook**, paste URL, tick events, install the app on the location (can stay private) | Workflow with a trigger, add action **Webhook** (POST, URL, optional Custom Data). This is how the existing n8n flows already work |
| Signed | Yes, Ed25519 (`X-GHL-Signature`) | Not documented **(unverified)**. Use the Custom Webhook action with an `Authorization: Bearer <secret>` header, which is a premium feature |
| Retries | Up to 12 retries with backoff and jitter. Logs for 30 days with manual resend | Not documented **(unverified)** |
| Payload | Fixed, documented per event | Contact data plus trigger objects (for example calendar data with a Booked-appointment trigger), as a schema, not a sample |
| Private Integration token | **Cannot subscribe to events.** The token we use today is API access only | n/a |

**Recommendation:** A (marketplace app) for appointments, calls and users, because it is signed, retried and logged. Use B only for something A does not cover (nothing so far is blocking). Keep the existing token for the pull sync.

### Events we need

All share the envelope `type`, `locationId`, and for retries the same `webhookId`.

**G1 Appointments**: `AppointmentCreate`, `AppointmentUpdate`, `AppointmentDelete`.
Payload nests under `appointment`: `id`, `calendarId`, `groupId`, `contactId`, `appointmentStatus`, `assignedUserId`, `users[]`, `startTime`, `endTime`, `dateAdded`, `dateUpdated`, `source`, `title`, `notes`.
- Maps one to one to `ghl_appointments`. `kind` comes from `groupId` / calendar name exactly as in `lib/sync-ghl.ts` (Intros group = discovery, Demos group = consultation, `FUP` in the name = followup).
- The docs say `AppointmentUpdate` fires when an appointment is updated, but do **not** say a status change to showed, noshow or cancelled fires it **(unverified, test first)**. If it does not, the 30 minute pull sync still catches status changes.
- Doc quirk: the example `type` on the Update and Delete pages says `AppointmentCreate`. Trust the real `type` string you receive.
- A reschedule keeps the same appointment `id` and changes `startTime`, so upsert by `id`.

**G2 Calls**: dialer calls are custom object records in `custom_objects.calls`, so the event is `RecordCreate` (and `RecordUpdate`).
Payload: `id`, `locationId`, `owners`, `properties` as `[{key, valueString}]`, `timestamp`. The documented sample has no object key **(unverified)**. Easiest safe handler: treat a record event as a nudge and run the incremental calls pull (`syncGhlCalls`), which stops at the first known record. Native GHL phone calls would instead arrive as `InboundMessage` / `OutboundMessage` with `messageType: CALL` and `callDuration`, which we do not use today.

**G3 Contacts (optional)**: `ContactCreate`, `ContactUpdate` carry a flat contact with `customFields: [{id, value}]` (ids only, no keys), `tags`, `phone`, `email`. No before/after values and no list of changed fields.

**G4 Users (optional)**: `UserCreate`, `UserUpdate`, `UserDelete`.

### Signature verification (marketplace webhooks)

- Headers: `X-GHL-Signature` (base64 Ed25519 signature of the **raw body**) and `X-GHL-Signature-Kid` (key id).
- Fetch the public key by id: `GET https://services.leadconnectorhq.com/marketplace/webhook/verification-key/{kid}`. Response has `algorithm` (must be `Ed25519`) and `publicKey` (PEM). Cache by `kid`.
- **Key rotation: the signing key rotates on 2026-12-21 at 07:30 UTC.** After that, webhooks are signed only with the new key. Looking the key up by `kid` handles this. Do not hard-code a single key.
- Reject missing or `N/A` signatures.

```ts
import { createPublicKey, verify } from "crypto";
const ok = (raw: Buffer, sigB64: string, pem: string) =>
  verify(null, raw, createPublicKey(pem), Buffer.from(sigB64, "base64"));
```

### Delivery behavior

| Item | Behavior |
|---|---|
| Success | any 2xx. 3xx, 4xx, 5xx or no answer are failures |
| Retries | up to 12 retries, exponential backoff with random jitter, stop on first 2xx |
| Timeout | no number in the docs. Answer immediately and process after |
| Duplicates | every attempt of one delivery has the same `webhookId`. Dedupe on it |
| Ordering | not documented. Compare `dateUpdated` before overwriting |
| Logs | Insights > Logs > Webhooks, 30 days, search by `webhookId`, manual resend of the latest failed attempt |
| Circuit breaker | URLs that got more than 10,000 webhooks in 3 days and succeeded less than 90% are warned, then paused until events are re-enabled in the dashboard |
| API rate limits (for our pull sync) | burst 100 requests per 10 s, 200,000 per day. Daily counter is shared by all Private Integration tokens of the location. 429 has no `Retry-After`; the sync already backs off |

### Not available as events

- No dedicated appointment status event, no call status event, no contract or document-signed event, no before/after values on any update event. Deals won and contract signing already reach Close (activity 11) through the existing GHL workflow and n8n, so we get them through C1.

---

## 3. Our receiving endpoints (built Dec 18, tested locally)

Code: `app/api/webhooks/close/route.ts`, `app/api/webhooks/ghl/route.ts`, `lib/webhooks.ts`, `lib/webhook-verify.ts`, table `webhook_events` (`supabase/migrations/0004_webhook_events.sql`). Local tests passed: bad or missing signature gets 401, a valid event is stored and applied, a duplicate is ignored, deletes work. The GHL signature check itself could not be exercised locally, since GHL holds the signing key; it is tested for the first time with a real delivery. What still has to happen is registering the subscriptions, which needs a public URL (section 4).

```
POST /api/webhooks/close   verify close-sig, store, upsert
POST /api/webhooks/ghl     verify X-GHL-Signature, store, upsert
```

Handler outline:
1. Read the **raw** body (`await req.text()`), verify the signature, else 401.
2. Insert into `webhook_events (source, event_id, type, received_at, payload, processed_at, error)` with a unique key `(source, event_id)`. If the insert conflicts, it is a duplicate: return 200.
3. Return 200 immediately, process after (Next.js `after()` or a quick inline upsert, both well under the 15 s limit).
4. Apply to the same tables the pull sync writes, with the same field mapping code, so both paths give identical rows. Upserts are idempotent.
5. Out-of-order protection: Close compares `event.date_updated`, GHL compares `dateUpdated`; skip if the stored row is newer.
6. A failed process stays in `webhook_events` with `error` set. The 30 minute pull sync repairs the row anyway.

New env vars: `CLOSE_WEBHOOK_SIGNATURE_KEY`, `GHL_WEBHOOK_PUBLIC_BASE` (optional, only if keys are pinned). Never commit them.

Endpoints must be reachable from the internet. `localhost` does not work, so webhooks need the deployed URL (or a temporary tunnel for testing).

## 4. Rollout order

1. Deploy the app (needs a public HTTPS URL).
2. Add `webhook_events` table and the Close endpoint, create the Close subscription (C1, C2), watch for a day, compare with the pull sync.
3. Create the GHL marketplace app, enable G1 and G2 events, test that a status change to showed or noshow fires `AppointmentUpdate`.
4. Keep `/api/sync/all` on the 30 minute schedule as reconciliation. If webhooks prove stable, lengthen it to hourly or daily.

## 5. Open questions

- Does `AppointmentUpdate` fire when staff mark showed or no-show? Test in the GHL Webhook Logs dashboard.
- Does a custom object `RecordCreate` payload say which object it belongs to? If not, use the nudge pattern.
- Can Close `extra_filter` select `custom_activity_type_id`? Not needed if the handler filters.
- Who creates the GHL marketplace app and installs it on the location (needs an agency or location admin)?
- Dialer calls in GHL stop at 2026-11-22. Check whether the dialer integration still writes records at all, before building G2.

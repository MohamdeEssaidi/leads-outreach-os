# Leads & Outreach OS

**A cold email operating system built on Google Sheets, Google Apps Script and [Resend](https://resend.com).**

Scrape leads, de-duplicate them, write and review each email, send inside a safe window with a daily cap, track delivery, opens, clicks and bounces, and get follow-up drafts created for you. Everything lives in one spreadsheet, with no paid CRM and no Zapier/Make credits needed.

![Dashboard](docs/screenshots/01-dashboard.png)

> **Status:** the Apps Script source (`Code.gs`) will be added to this repository by the owner. Until then this README documents how the system is built and used. All screenshots are blurred: no lead names, email addresses, API keys or tokens are shown.

---

## Table of contents

1. [What it does](#what-it-does)
2. [How it works](#how-it-works)
3. [The tabs](#the-tabs)
4. [Statuses and stages](#statuses-and-stages)
5. [Settings](#settings)
6. [One-time setup](#one-time-setup)
7. [Your daily loop](#your-daily-loop)
8. [Automations](#automations)
9. [Safety rules built in](#safety-rules-built-in)
10. [Security and secrets](#security-and-secrets)
11. [Troubleshooting](#troubleshooting)
12. [Repository layout](#repository-layout)

---

## What it does

- **One lead = one row in `Leads`. One email = one row in `Outreach`.** Stages, follow-up dates, campaign stats and the dashboard are all calculated for you.
- **Import and de-duplicate** scraped leads (for example from Apify / Google Maps) by place ID or business name + city. Junk and invalid addresses are dropped.
- **Human in the loop:** every first email is a Draft you write and approve. Nothing is sent until you set it to `Approved` and the master switch is on.
- **Sends through the Resend API** inside a send window (days + hours in your recipients' time zone), with a daily cap and a per-run cap to protect your domain reputation.
- **Scheduling:** give an approved email a `scheduled_for` time and it is handed to Resend to deliver at that time.
- **Tracks results** (Delivered, Opened, Clicked, Bounced, Complained) by syncing with Resend every hour, plus an optional real-time webhook.
- **Suppression list:** bounced and complained addresses are added automatically and never emailed again. You can add opt-outs by hand.
- **Follow-ups:** when a follow-up is due, a Draft follow-up is created each morning from your template.
- **Dashboard:** KPIs, today's to-do list and the pipeline by stage. **Campaigns** tab: live stats per campaign.

## How it works

```
 Apify / Google Maps scrape
            │
            ▼
   ┌────────────────┐   daily or menu    ┌───────────┐
   │  Import tab    │ ─────────────────▶ │  Leads    │  (de-duplicated master list)
   └────────────────┘                    └─────┬─────┘
                                               │ menu: Create draft rows for selected leads
                                               ▼
                                         ┌───────────┐  you write subject + HTML,
                                         │ Outreach  │  then set status = Approved
                                         └─────┬─────┘
                       every 10 min (inside    │
                       the send window)        ▼
                                         ┌───────────┐
                                         │  Resend   │  sends / schedules the email
                                         └─────┬─────┘
                 hourly status sync +          │
                 optional webhook              ▼
        ┌──────────┐   ┌──────────────┐   ┌───────────┐   ┌───────────┐
        │  Events  │   │ Suppression  │   │ Campaigns │   │ Dashboard │
        └──────────┘   └──────────────┘   └───────────┘   └───────────┘
```

## The tabs

| Tab | What it's for | Who edits it |
|---|---|---|
| **Dashboard** | KPIs (total leads, emails sent, delivered %, open rate, bounce rate, replies), today's to-do list, pipeline by stage. | Read-only |
| **Leads** | Master list of businesses. | You edit `stage` (for replies), `emails`, `notes`, `campaign`. The script writes `touches`, `last_contacted`, `next_follow_up` and the automatic stages. |
| **Outreach** | Every email: first touch and follow-ups. | You edit `to`, `subject`, `html`, `status` (Draft → Approved, or Cancelled) and `scheduled_for`. The script writes the rest. |
| **Campaigns** | One row per campaign with live stats. Add a new code (e.g. `CP-0002`) and it appears in the dropdowns. | You add campaigns |
| **Events** | Raw Resend events (from the hourly sync history and the optional webhook). | Don't edit (protected) |
| **Suppression** | Addresses that must never be emailed. | Automatic for bounces/complaints; add opt-outs by hand |
| **Import** | Landing zone for newly scraped leads. `import_status` tells you what happened to each row. Delete processed rows whenever you like. | You paste or push rows here |
| **Settings** | Sender, send window, daily cap, follow-up timing and templates, master on/off switch. | You |
| **Guide** | The in-sheet version of this guide. | Read-only |

<details>
<summary><b>Column reference</b></summary>

**Leads:** `lead_id`, `business_name`, `category`, `city`, `stage`, `emails`, `website`, `phone`, `rating`, `reviews`, `campaign`, `touches`, `last_contacted`, `next_follow_up`, `notes`, `address`, `state`, `country`, `maps_url`, `place_id`, `domain`, `source`, `added_at`

**Outreach:** `outreach_id`, `lead_id`, `business_name`, `campaign`, `step`, `status`, `to`, `subject`, `html`, plus `scheduled_for`, `resend_id`, `sent_at`, `last_event_at`, `opens`, `clicks`, `error`, `created_at`

**Campaigns:** `campaign`, `name`, `angle_offer`, `target_industries`, `start_date`, `status`, `notes`, then calculated `leads`, `drafts`, `approved`, `sent`, `delivered`, `opened`, `clicked`, `bounced`, `replied`, `open_rate`, `reply_rate`

**Events:** `event_at`, `event_type`, `recipient`, `resend_id`, `outreach_id`, `lead_id`, `link`, `event_key`, `source`

**Suppression:** `email`, `reason` (Bounced / Complained / Unsubscribed), `added_at`, `note`

**Import:** `business_name`, `category`, `website`, `emails`, `phone`, `address`, `city`, `state`, `country`, `rating`, `reviews`, `maps_url`, `place_id`, `campaign`, `notes`, `import_status`

</details>

### Screenshots

| Outreach (every email is a row) | Campaigns with live stats |
|---|---|
| ![Outreach](docs/screenshots/02-outreach.png) | ![Campaigns](docs/screenshots/03-campaigns.png) |

| Campaign stats | Events from Resend |
|---|---|
| ![Campaign stats](docs/screenshots/04-campaign-stats.png) | ![Events](docs/screenshots/05-events.png) |

| Suppression list | Import landing zone |
|---|---|
| ![Suppression](docs/screenshots/06-suppression.png) | ![Import](docs/screenshots/07-import.png) |

| Import results (de-duplication) | Settings |
|---|---|
| ![Import details](docs/screenshots/08-import-details.png) | ![Settings](docs/screenshots/09-settings.png) |

## Statuses and stages

### Outreach `status` (one email)

| Status | Meaning |
|---|---|
| `Draft` | Created, waiting for you to write or review it. Never sent. |
| `Approved` | Ready. Sent on the next run inside the send window (or immediately from the menu). |
| `Sending` | In flight. If a run is interrupted, it is retried safely with the same idempotency key. |
| `Scheduled` | Handed to Resend with a future `scheduled_for` time. |
| `Sent` → `Delivered` → `Opened` → `Clicked` | Progress reported by Resend. A status only moves forward. |
| `Delivery Delayed` | Resend is retrying delivery. |
| `Bounced` / `Complained` | The address is added to Suppression automatically. |
| `Failed` / `Skipped` | Not sent. The `error` column says why (empty subject, suppressed address, lead already replied, etc.). |
| `Cancelled` | You cancelled it. Never sent. |

### Leads `stage` (one business)

**Automatic:** `No Email` → `New` (has an email) → `Drafted` (has a draft) → `Contacted` (sent) → `Opened` → `Clicked`. `Bounced` = every send bounced.

**Manual** (set by you when someone replies): `Replied`, `Interested`, `Meeting Booked`, `Won`, `Not Interested`, `Do Not Contact`. Manual stages are **never overwritten** and **stop all sending and follow-ups** to that lead. `Do Not Contact` is also set automatically on a spam complaint.

## Settings

All behaviour is controlled from the **Settings** tab. No code changes needed.

| Setting | Example | What it does |
|---|---|---|
| `sending_enabled` | ☐ / ☑ | Master switch. Nothing is sent while it is off. |
| `from_address` | `Your Name <you@yourdomain.com>` | Sender. Must be on a domain verified in Resend. |
| `reply_to` | `you@yourdomain.com` | Where replies go. |
| `default_campaign` | `CP-0001` | Campaign given to imported leads that have none. |
| `send_timezone` | `America/New_York` | Time zone of your **recipients**. The send window uses it. |
| `send_days` | `Mon,Tue,Wed,Thu,Fri` | Days emails may go out. |
| `send_start_hour` / `send_end_hour` | `9` / `17` | Sending hours (0-23) in `send_timezone`. |
| `daily_send_cap` | `100` | Max emails per day (protects domain reputation). |
| `max_per_run` | `20` | Max emails per 10-minute run. |
| `follow_up_gaps_days` | `3,5` | Days to wait after touch 1, touch 2, … before a follow-up is due. |
| `max_touches` | `3` | Total emails per lead, including the first one. |
| `auto_approve_followups` | ☐ | Off = follow-ups are created as Draft for you to review. On = created as Approved. |
| `followup_subject` | `{{prev_subject}}` | Follow-up subject. Placeholders: `{{prev_subject}}` `{{business_name}}` `{{category}}` `{{city}}` |
| `followup_html` | `<p>Hi {{business_name}} team, …</p>` | Follow-up body (HTML). Same placeholders. |
| `footer_html` | *(optional)* | HTML added to the end of every email at send time (e.g. opt-out line, postal address). |
| `webhook_token` | *(filled by Setup)* | Secret part of the webhook URL. **Keep it private.** |
| `last_send_run` / `last_status_sync` | *(automatic)* | Shown on the Dashboard. |

## One-time setup

About 5 minutes. You need a Google account and a [Resend](https://resend.com) account with a **verified sending domain**.

1. **Copy the spreadsheet** (or build the tabs listed above, with the same header names in row 1).
2. **Add the script:** Extensions → Apps Script → delete the sample code → paste `Code.gs` from this repository → Save. Reload the spreadsheet. A new menu **📬 Outreach OS** appears.
3. **Set your Resend API key:** 📬 Outreach OS → ⚙️ Setup → **1. Set Resend API key**.
   - Use a key with **Full access**. A "Sending access" key cannot read delivery status.
   - The key is stored in the script's private **Script Properties** (`RESEND_API_KEY`), never in the sheet and never in this repo.
4. **Test the connection:** ⚙️ Setup → **2. Test Resend connection**. It lists your Resend domains and checks that your `from_address` domain is verified.
5. **Install the automations:** ⚙️ Setup → **3. Install automations (triggers)**. Approve the Google permission prompt.
6. **Review the Settings tab**, then tick `sending_enabled`. Nothing is ever sent before this.
7. **Optional, real-time tracking:** in the Apps Script editor, Deploy → New deployment → **Web app** (Execute as: *Me*, Who has access: *Anyone*). Then ⚙️ Setup → **Show webhook URL** and add it in Resend → Webhooks (select all `email.*` events). The hourly sync works without it; the webhook adds instant updates and exact open/click counts.

![Setup guide](docs/screenshots/10-guide-setup.png)

## Your daily loop

![How this OS works](docs/screenshots/11-guide-overview.png)

1. **Get leads in.** Scrape with Apify (or any source) and put the rows in the **Import** tab (pasted, or pushed with a small helper script). The script de-duplicates them into **Leads** every morning, or right away with menu → **📥 Process Import tab → Leads**.
2. **Create drafts.** In **Leads**, filter to leads that need a first draft, select the rows, then menu → **✍️ Create draft rows for selected leads**.
3. **Write and approve.** In **Outreach**, filter to drafts to review, write or paste the `subject` and `html`, then set `status` to **Approved**. Optionally set `scheduled_for`.
4. **Sending happens automatically** every 10 minutes inside your send window. To send right away, use menu → **🚀 Send approved emails now** (ignores the send window, still respects the daily cap and the suppression list).
5. **Results come back** from Resend every hour (or instantly with the webhook). Bounced and complained addresses go to **Suppression** and are never emailed again.
6. **Follow-ups.** When `next_follow_up` is due, a follow-up Draft is created each morning from your Settings template. Review it and approve it.
7. **Replies.** When someone replies, set the lead's `stage` to Replied / Interested / Meeting Booked / Won / Not Interested / Do Not Contact. That stops all follow-ups for that lead.

### Menu reference

| Menu item | What it does |
|---|---|
| 🚀 Send approved emails now | Sends Approved rows now (past or empty `scheduled_for`) and schedules future ones on Resend. Respects the daily cap, `max_per_run` and suppression. |
| 🔄 Sync email statuses from Resend | Pulls the latest status for recent emails. |
| 🔔 Create follow-up drafts (due today) | Creates follow-up rows for leads whose follow-up is due. |
| ✍️ Create draft rows for selected leads | Creates one Draft per selected lead (skips leads that already have one or have a manual stage). |
| 📥 Process Import tab → Leads | Imports and de-duplicates new rows. |
| 🧮 Recalculate lead stages | Recomputes stage, touches, last contacted and next follow-up for every lead. |
| ⚙️ Setup | Set API key, test connection, install or remove automations, show webhook URL. |

## Automations

Installed by ⚙️ Setup → 3:

| Trigger | When | What |
|---|---|---|
| `triggerSend` | Every 10 minutes | Sends Approved emails, only inside the send window. |
| `triggerSync` | Every hour | Syncs statuses from Resend for emails sent in the last 30 days. |
| `triggerDaily` | Every day around 7 AM | Processes Import, creates follow-up drafts, recalculates lead stages. |

All runs use a script lock, so two runs never write at the same time.

## Safety rules built in

- Never sends while `sending_enabled` is off, outside `send_days` / send hours, or above `daily_send_cap`.
- Skips suppressed, invalid and junk addresses (placeholder addresses, image file names, etc.).
- Won't send a **first** email to an address already emailed for another lead.
- **Idempotent:** an interrupted send is retried with the same Resend idempotency key, so it is never sent twice.
- Manual stages (Replied, Not Interested, Do Not Contact, …) stop all sending to that lead.
- Statuses only move forward (a late "delivered" event can't overwrite "opened").
- Respects Resend rate limits: if Resend says "slow down", the rest waits for the next run.

## Security and secrets

- **No secrets live in this repository or in the sheet.** The Resend API key is stored in Apps Script **Script Properties** (`RESEND_API_KEY`), entered through the Setup menu.
- The webhook URL contains a secret token (`WEBHOOK_TOKEN`). Treat that URL like a password. If it leaks, delete the token in Script Properties and run Setup → Show webhook URL to generate a new one, then update it in Resend.
- Never commit an exported copy of the sheet: it contains your leads' personal data. The `.gitignore` blocks CSV/XLSX exports and common credential files.
- When you share the spreadsheet, share a copy without lead data.

## Troubleshooting

| Problem | Fix |
|---|---|
| Nothing is sending | Check `sending_enabled` is ticked, the time is inside the send window, and the daily cap isn't reached. The Dashboard shows the last send run. |
| "Resend connection failed (401/403)" | Use a **Full access** API key. |
| Emails rejected by Resend | The `from_address` domain must be verified in Resend. Run Setup → 2. Test Resend connection. |
| A row says `Skipped` or `Failed` | Read the `error` column: empty subject or body, no valid recipient, suppressed address, or lead in a manual stage. Fix it and set the status back to Approved. |
| `scheduled_for` is ignored or held | Use a real date or an ISO time such as `2026-12-17T09:00:00.000Z`. Resend accepts schedules up to 30 days ahead. |
| Statuses don't update | Check the automations are installed (Setup → 3) and the API key has Full access. |

## Repository layout

```
leads-outreach-os/
├── README.md
├── .gitignore
├── docs/
│   └── screenshots/      # blurred screenshots used in this README
└── Code.gs               # Apps Script source (added by the owner)
```

---

Built by **The Digiter**: automation with Google Apps Script, Make.com and n8n.

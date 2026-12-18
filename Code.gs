var SH = {
  LEADS: 'Leads', OUT: 'Outreach', EVENTS: 'Events', CAMPAIGNS: 'Campaigns',
  IMPORT: 'Import', SUPP: 'Suppression', SETTINGS: 'Settings'
};
var RESEND = 'https://api.resend.com';
var STATUS_RANK = {
  'Draft': 0, 'Approved': 1, 'Sending': 2, 'Scheduled': 2.5, 'Sent': 3, 'Delivery Delayed': 3.5,
  'Delivered': 4, 'Opened': 5, 'Clicked': 6, 'Complained': 9
};
var BAD_STATUSES = ['Bounced', 'Failed'];
var PENDING_STATUSES = ['Draft', 'Approved', 'Sending'];
var MANUAL_STAGES = ['Replied', 'Interested', 'Meeting Booked', 'Won', 'Not Interested', 'Do Not Contact'];
var FOLLOWUP_STAGES = ['Contacted', 'Opened', 'Clicked'];
var EVENT_TO_STATUS = {
  'scheduled': 'Scheduled',
  'sent': 'Sent', 'delivered': 'Delivered', 'delivery_delayed': 'Delivery Delayed',
  'opened': 'Opened', 'clicked': 'Clicked', 'bounced': 'Bounced',
  'complained': 'Complained', 'failed': 'Failed', 'canceled': 'Cancelled', 'cancelled': 'Cancelled'
};
var EMAIL_RE = /^[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}$/;
var JUNK_RE = /(filler@godaddy\.com|sentry\.io|@example\.|@domain\.com|yourstore\.com|yourname|@email\.com$|\.(png|jpe?g|gif|webp)$)/i;
var SYNC_MAX_PER_RUN = 150;
var SYNC_MAX_AGE_DAYS = 30;
var SCHEDULE_MAX_DAYS = 30; // Resend accepts scheduled_at up to 30 days ahead

// ───────────────────────── menu ─────────────────────────
function onOpen() {
  SpreadsheetApp.getUi().createMenu('📬 Outreach OS')
    .addItem('🚀 Send approved emails now', 'menuSendNow')
    .addItem('🔄 Sync email statuses from Resend', 'menuSyncStatuses')
    .addItem('🔔 Create follow-up drafts (due today)', 'menuCreateFollowUps')
    .addItem('✍️ Create draft rows for selected leads', 'menuCreateDraftsForSelection')
    .addItem('📥 Process Import tab → Leads', 'menuProcessImport')
    .addItem('🧮 Recalculate lead stages', 'menuRecalcLeads')
    .addSeparator()
    .addSubMenu(SpreadsheetApp.getUi().createMenu('⚙️ Setup')
      .addItem('1. Set Resend API key', 'menuSetApiKey')
      .addItem('2. Test Resend connection', 'menuTestConnection')
      .addItem('3. Install automations (triggers)', 'menuInstallTriggers')
      .addItem('Show webhook URL (optional)', 'menuShowWebhookUrl')
      .addItem('Remove automations', 'menuRemoveTriggers'))
    .addToUi();
}

// ───────────────────────── menu handlers ─────────────────────────
function menuSendNow() {
  var ui = SpreadsheetApp.getUi();
  var n = countRowsWithStatus_('Approved');
  if (!n) { ui.alert('There are no rows with status "Approved" in Outreach.'); return; }
  var s = getSettings_();
  if (s.sending_enabled !== true) {
    ui.alert('Sending is switched OFF.\n\nTick "sending_enabled" in the Settings tab first.');
    return;
  }
  var r = ui.alert('Send now?',
    n + ' approved email(s) are waiting.\n\nRows with an empty or past scheduled_for are sent right away (ignoring the send window). ' +
    'Rows with a future scheduled_for are scheduled on Resend for that time. Still respects the daily cap (' +
    s.daily_send_cap + '), max_per_run (' + s.max_per_run + ') and the suppression list.', ui.ButtonSet.OK_CANCEL);
  if (r !== ui.Button.OK) return;
  var res = sendApproved_({ ignoreWindow: true });
  ui.alert('Done', res.summary, ui.ButtonSet.OK);
}
function menuSyncStatuses() { var res = syncStatuses_(); SpreadsheetApp.getUi().alert(res.summary); }
function menuCreateFollowUps() { var res = createFollowUps_(); SpreadsheetApp.getUi().alert(res.summary); }
function menuProcessImport() { var res = processImport_(); SpreadsheetApp.getUi().alert(res.summary); }
function menuRecalcLeads() { var n = withLock_(function () { return recalcLeads_(); }); SpreadsheetApp.getUi().alert('Lead stages recalculated. ' + n + ' cell(s) updated.'); }

function menuCreateDraftsForSelection() {
  var ui = SpreadsheetApp.getUi();
  var sheet = SpreadsheetApp.getActiveSheet();
  if (sheet.getName() !== SH.LEADS) { ui.alert('Select one or more rows in the Leads tab first.'); return; }
  var rows = {};
  var ranges = sheet.getActiveRangeList() ? sheet.getActiveRangeList().getRanges() : [];
  ranges.forEach(function (rg) {
    for (var r = rg.getRow(); r < rg.getRow() + rg.getNumRows(); r++) if (r > 1) rows[r] = true;
  });
  var rowNums = Object.keys(rows).map(Number);
  if (!rowNums.length) { ui.alert('Select one or more lead rows (not the header).'); return; }
  var res = withLock_(function () { return createDraftRows_(rowNums); });
  ui.alert(res.summary);
}

function menuSetApiKey() {
  var ui = SpreadsheetApp.getUi();
  var r = ui.prompt('Resend API key',
    'Paste a Resend API key with FULL ACCESS (needed to read delivery status).\nIt is stored in this script\'s private properties, never in the sheet.',
    ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  var key = r.getResponseText().trim();
  if (!/^re_[A-Za-z0-9_]+$/.test(key)) { ui.alert('That does not look like a Resend key (it should start with "re_"). Nothing saved.'); return; }
  PropertiesService.getScriptProperties().setProperty('RESEND_API_KEY', key);
  ui.alert('API key saved. Next: ⚙️ Setup → 2. Test Resend connection.');
}

function menuTestConnection() {
  var ui = SpreadsheetApp.getUi();
  var resp = resendRequest_('get', '/domains');
  if (resp.code !== 200) {
    ui.alert('Resend connection failed (' + resp.code + '):\n' + resp.message +
      (resp.code === 401 || resp.code === 403 ? '\n\nUse an API key with "Full access" — a "Sending access" key cannot read email status.' : ''));
    return;
  }
  var list = (resp.json.data || []).map(function (d) { return '• ' + d.name + ' — ' + d.status; }).join('\n');
  var from = String(getSettings_().from_address || '');
  var fromDomain = (from.match(/@([^>\s]+)/) || [])[1] || '';
  var ok = (resp.json.data || []).some(function (d) { return d.name.toLowerCase() === fromDomain.toLowerCase() && d.status === 'verified'; });
  ui.alert('Connected to Resend ✅\n\nDomains:\n' + (list || '(none)') + '\n\nfrom_address domain "' + fromDomain + '": ' +
    (ok ? 'verified ✅' : 'NOT verified ❌ — emails will be rejected until it is.'));
}

function menuInstallTriggers() {
  removeTriggers_();
  ScriptApp.newTrigger('triggerSend').timeBased().everyMinutes(10).create();
  ScriptApp.newTrigger('triggerSync').timeBased().everyHours(1).create();
  ScriptApp.newTrigger('triggerDaily').timeBased().everyDays(1).atHour(7).create();
  ensureWebhookToken_();
  SpreadsheetApp.getUi().alert('Automations installed ✅\n\n• Every 10 min: send Approved emails (inside your send window)\n' +
    '• Every hour: sync statuses from Resend\n• Every day ~7am: create follow-up drafts, process Import, recalc stages\n\n' +
    'Remember: nothing is sent until "sending_enabled" is ticked in Settings.');
}
function menuRemoveTriggers() { removeTriggers_(); SpreadsheetApp.getUi().alert('All automations removed.'); }

function menuShowWebhookUrl() {
  var token = ensureWebhookToken_();
  var url = '';
  try { url = ScriptApp.getService().getUrl() || ''; } catch (e) { url = ''; }
  var html = HtmlService.createHtmlOutput(
    '<div style="font-family:Arial;font-size:13px;line-height:1.5">' +
    (url ? '<b>Webhook URL</b> (paste into Resend → Webhooks → Add endpoint, select all email.* events):<br>' +
      '<textarea style="width:100%;height:70px" readonly>' + url + '?token=' + token + '</textarea>'
      : '<b>Not deployed yet.</b><br>1. In the Apps Script editor click <b>Deploy → New deployment</b>.<br>' +
      '2. Type: <b>Web app</b>. Execute as: <b>Me</b>. Who has access: <b>Anyone</b>. Deploy.<br>' +
      '3. Run this menu item again to get the URL.<br>') +
    '<p style="color:#6b7280">The webhook is optional — hourly sync already updates statuses. ' +
    'It adds real-time updates and open/click counts. Keep the token secret.</p></div>')
    .setWidth(560).setHeight(260);
  SpreadsheetApp.getUi().showModalDialog(html, 'Resend webhook');
}

// ───────────────────────── trigger entry points ─────────────────────────
function triggerSend() { sendApproved_({ ignoreWindow: false }); }
function triggerSync() { syncStatuses_(); }
function triggerDaily() { processImport_(); createFollowUps_(); withLock_(function () { recalcLeads_(); }); }

// ───────────────────────── SENDING ─────────────────────────
// scheduled_for empty or in the past  -> sent right away
// scheduled_for in the future         -> sent to Resend now with scheduled_at, status "Scheduled"
// scheduled_for unreadable / >30 days -> held as Approved with a note
function sendApproved_(opts) {
  return withLock_(function () {
    var s = getSettings_();
    if (s.sending_enabled !== true) return { summary: 'Sending is OFF (Settings → sending_enabled).' };
    if (!getApiKey_()) return { summary: 'No Resend API key. Use ⚙️ Setup → 1. Set Resend API key.' };
    var tz = String(s.send_timezone || 'America/New_York');
    var now = new Date();
    if (!opts.ignoreWindow && !inSendWindow_(now, tz, s.send_days, s.send_start_hour, s.send_end_hour)) {
      return { summary: 'Outside the send window — nothing sent.' };
    }

    var out = readTable_(SH.OUT);
    var leads = readTable_(SH.LEADS);
    var leadByid = indexBy_(leads, 'lead_id');
    var suppressed = getSuppressedSet_();

    // daily cap (scheduled emails count on the day they are scheduled for)
    var today = Utilities.formatDate(now, tz, 'yyyy-MM-dd');
    var sentToday = 0;
    var alreadyEmailed = {}; // address -> lead_id(s) for first-touch duplicate guard
    out.rows.forEach(function (r) {
      var sa = r.get('sent_at');
      if (sa instanceof Date && Utilities.formatDate(sa, tz, 'yyyy-MM-dd') === today) sentToday++;
      if (r.get('resend_id')) parseEmails_(r.get('to')).forEach(function (a) {
        (alreadyEmailed[a.toLowerCase()] = alreadyEmailed[a.toLowerCase()] || {})[String(r.get('lead_id'))] = true;
      });
    });
    var cap = Number(s.daily_send_cap) || 50;
    var perRun = Number(s.max_per_run) || 20;
    var budget = Math.min(cap - sentToday, perRun);
    if (budget <= 0) return { summary: 'Daily cap reached (' + cap + '). Nothing sent.' };

    // candidates: every Approved row + stuck Sending rows
    var candidates = out.rows.filter(function (r) {
      var st = r.get('status');
      return st === 'Sending' || st === 'Approved';
    }).sort(function (a, b) {
      var sa = toDate_(a.get('scheduled_for')) || new Date(0);
      var sb = toDate_(b.get('scheduled_for')) || new Date(0);
      return sa - sb || a.rowNum - b.rowNum;
    });

    var sent = 0, scheduled = 0, failed = 0, skipped = 0, held = 0, stoppedReason = '';
    for (var i = 0; i < candidates.length; i++) {
      if (sent + scheduled >= budget) { stoppedReason = ' Stopped at the per-run/daily limit.'; break; }
      var r = candidates[i];
      var oid = String(r.get('outreach_id'));
      var lead = leadByid[String(r.get('lead_id'))];
      var idemKey, droppedNote = '';

      var sfDate = toDate_(r.get('scheduled_for'));
      if (sfDate === false && r.get('status') === 'Approved') {
        r.set('error', 'scheduled_for is not a readable date — fix it (e.g. 2026-12-17T09:00:00.000Z). Not sent.');
        held++; continue;
      }
      var scheduleAt = (sfDate && sfDate.getTime() > now.getTime() + 60 * 1000) ? sfDate : null;
      if (scheduleAt && scheduleAt.getTime() - now.getTime() > SCHEDULE_MAX_DAYS * 86400000 && r.get('status') === 'Approved') {
        r.set('error', 'scheduled_for is more than ' + SCHEDULE_MAX_DAYS + ' days ahead — Resend cannot hold it yet. Will retry later.');
        held++; continue;
      }

      if (r.get('status') === 'Sending') {
        // a previous run was interrupted mid-send: retry with the SAME key (Resend de-duplicates for 24h)
        var m = String(r.get('error') || '').match(/^sending\|([^|]+)\|(.+)$/);
        var started = m ? new Date(m[2]) : null;
        if (!m || !started || isNaN(started) || (now - started) > 23 * 3600 * 1000) {
          r.set('status', 'Failed');
          r.set('error', 'Send was interrupted and its outcome is unknown. Check Resend → Emails before re-approving.');
          failed++; continue;
        }
        idemKey = m[1];
      } else {
        // validation
        var problem = '';
        if (!lead) problem = 'lead_id ' + r.get('lead_id') + ' not found in Leads';
        else if (MANUAL_STAGES.indexOf(lead.get('stage')) >= 0) problem = 'Lead stage is "' + lead.get('stage') + '"';
        else if (!String(r.get('subject')).trim()) problem = 'Subject is empty';
        else if (!String(r.get('html')).trim()) problem = 'HTML body is empty';
        var recips = [];
        if (!problem) {
          var all = parseEmails_(r.get('to'));
          var dropped = [];
          all.forEach(function (a) {
            var low = a.toLowerCase();
            var other = alreadyEmailed[low] ? Object.keys(alreadyEmailed[low]).filter(function (l) { return l !== String(r.get('lead_id')); }) : [];
            if (!EMAIL_RE.test(a) || JUNK_RE.test(a)) dropped.push(a + ' (invalid)');
            else if (suppressed[low]) dropped.push(a + ' (suppressed)');
            else if (Number(r.get('step')) <= 1 && other.length) dropped.push(a + ' (already emailed for lead ' + other.join('/') + ')');
            else recips.push(a);
          });
          if (!recips.length) problem = all.length ? 'No sendable recipient: ' + dropped.join(', ') : 'No recipient in "to"';
          else if (recips.length > 50) problem = 'More than 50 recipients';
          else if (dropped.length) { r.set('to', recips.join(', ')); droppedNote = 'Removed from to: ' + dropped.join(', '); }
        }
        if (problem) { r.set('status', 'Skipped'); r.set('error', problem); skipped++; continue; }
        idemKey = oid + '-' + now.getTime();
        r.set('status', 'Sending');
        r.set('error', 'sending|' + idemKey + '|' + now.toISOString());
        SpreadsheetApp.flush();
      }

      var body = buildPayload_(r, s, scheduleAt);
      var resp = resendRequest_('post', '/emails', body, { 'Idempotency-Key': idemKey });
      if (resp.code === 200 && resp.json && resp.json.id) {
        r.set('resend_id', resp.json.id);
        if (scheduleAt) {
          r.set('status', 'Scheduled');
          r.set('sent_at', scheduleAt); // the time Resend will deliver it
          scheduled++;
        } else {
          r.set('status', 'Sent');
          r.set('sent_at', new Date());
          sent++;
        }
        r.set('error', droppedNote);
        parseEmails_(r.get('to')).forEach(function (a) {
          (alreadyEmailed[a.toLowerCase()] = alreadyEmailed[a.toLowerCase()] || {})[String(r.get('lead_id'))] = true;
        });
      } else if (resp.code === 429) {
        r.set('status', 'Approved');
        r.set('error', 'Rate limited by Resend — will retry next run');
        stoppedReason = ' Resend rate limit hit; the rest will go next run.';
        break;
      } else {
        r.set('status', 'Failed');
        r.set('error', 'Resend ' + resp.code + ': ' + resp.message);
        failed++;
      }
      SpreadsheetApp.flush();
      Utilities.sleep(600); // stay under Resend's request-rate limit
    }

    setSetting_('last_send_run', new Date());
    recalcLeads_();
    return { summary: 'Sent now: ' + sent + ' · Scheduled on Resend: ' + scheduled + ' · Failed: ' + failed +
      ' · Skipped: ' + skipped + (held ? ' · Held (bad or too-far date): ' + held : '') + '.' + stoppedReason };
  });
}

function buildPayload_(r, s, scheduleAt) {
  var html = String(r.get('html'));
  if (String(s.footer_html || '').trim()) html += String(s.footer_html);
  var body = {
    from: String(s.from_address),
    to: parseEmails_(r.get('to')),
    subject: String(r.get('subject')).trim(),
    html: html,
    tags: [
      { name: 'outreach_id', value: tagValue_(r.get('outreach_id')) },
      { name: 'lead_id', value: tagValue_(r.get('lead_id')) },
      { name: 'campaign', value: tagValue_(r.get('campaign') || 'none') }
    ]
  };
  if (String(s.reply_to || '').trim()) body.reply_to = String(s.reply_to).trim();
  if (scheduleAt) body.scheduled_at = scheduleAt.toISOString();
  return body;
}

// ───────────────────────── STATUS SYNC (polling) ─────────────────────────
function syncStatuses_() {
  return withLock_(function () {
    if (!getApiKey_()) return { summary: 'No Resend API key set.' };
    var out = readTable_(SH.OUT);
    var cutoff = Date.now() - SYNC_MAX_AGE_DAYS * 86400000;
    var poll = ['Scheduled', 'Sent', 'Delivery Delayed', 'Delivered', 'Opened'];
    var cands = out.rows.filter(function (r) {
      var sa = r.get('sent_at');
      return r.get('resend_id') && poll.indexOf(r.get('status')) >= 0 && sa instanceof Date && sa.getTime() >= cutoff;
    }).sort(function (a, b) { return b.get('sent_at') - a.get('sent_at'); }).slice(0, SYNC_MAX_PER_RUN);

    var changed = 0, errors = 0;
    cands.forEach(function (r) {
      var resp = resendRequest_('get', '/emails/' + encodeURIComponent(r.get('resend_id')));
      Utilities.sleep(550);
      if (resp.code !== 200) { errors++; return; }
      var newStatus = EVENT_TO_STATUS[String(resp.json.last_event || '').toLowerCase()];
      if (!newStatus) return;
      if (applyEventToRow_(r, newStatus, new Date(), null, false)) changed++;
    });
    setSetting_('last_status_sync', new Date());
    recalcLeads_();
    return { summary: 'Checked ' + cands.length + ' email(s). Updated: ' + changed + (errors ? ' · API errors: ' + errors : '') + '.' };
  });
}

/** Applies a status to an Outreach row with the ranking rules. Returns true if anything changed. */
function applyEventToRow_(r, newStatus, when, recipients, increment) {
  var cur = String(r.get('status'));
  var next = nextStatus_(cur, newStatus);
  var changed = false;
  if (next.status !== cur) { r.set('status', next.status); changed = true; }
  if (next.note) {
    var err = String(r.get('error') || '');
    if (err.indexOf(next.note) < 0) { r.set('error', err ? err + '; ' + next.note : next.note); changed = true; }
  }
  if (changed || newStatus === 'Opened' || newStatus === 'Clicked') r.set('last_event_at', when);
  if (newStatus === 'Opened' || newStatus === 'Clicked') {
    var col = newStatus === 'Opened' ? 'opens' : 'clicks';
    var n = Number(r.get(col)) || 0;
    if (increment) { r.set(col, n + 1); changed = true; }          // webhook: one event = +1
    else if (n === 0) { r.set(col, 1); changed = true; }          // polling: we only know it happened
  }
  if (newStatus === 'Bounced' || newStatus === 'Complained') {
    var to = recipients || parseEmails_(r.get('to'));
    if (to.length === 1 || newStatus === 'Complained') to.forEach(function (a) { addSuppression_(a, newStatus, 'Outreach ' + r.get('outreach_id')); });
    // every recipient of this email has now bounced/complained and nobody opened it → treat the email as Bounced
    var sup = getSuppressedSet_();
    var all = parseEmails_(r.get('to'));
    if (newStatus === 'Bounced' && all.length && all.every(function (x) { return sup[x.toLowerCase()]; }) &&
        (STATUS_RANK[r.get('status')] || 0) < STATUS_RANK['Opened'] && r.get('status') !== 'Bounced') {
      r.set('status', 'Bounced'); changed = true;
    }
  }
  return changed;
}

/** Pure status-transition rule (also unit-tested). */
function nextStatus_(cur, incoming) {
  if (incoming === 'Cancelled') return { status: (STATUS_RANK[cur] || 0) <= STATUS_RANK['Sent'] ? 'Cancelled' : cur };
  if (BAD_STATUSES.indexOf(incoming) >= 0) {
    if ((STATUS_RANK[cur] || 0) < STATUS_RANK['Delivered'] && BAD_STATUSES.indexOf(cur) < 0 && cur !== 'Complained') return { status: incoming };
    return { status: cur, note: incoming === cur ? '' : incoming.toLowerCase() + ' on a recipient' };
  }
  if (BAD_STATUSES.indexOf(cur) >= 0) return { status: STATUS_RANK[incoming] >= STATUS_RANK['Delivered'] ? incoming : cur };
  if (STATUS_RANK[incoming] === undefined) return { status: cur };
  return { status: STATUS_RANK[incoming] > (STATUS_RANK[cur] || 0) ? incoming : cur };
}

// ───────────────────────── WEBHOOK (optional) ─────────────────────────
function doPost(e) {
  try {
    var expected = PropertiesService.getScriptProperties().getProperty('WEBHOOK_TOKEN');
    if (!expected || !e || !e.parameter || e.parameter.token !== expected) return text_('unauthorized');
    var evt = JSON.parse(e.postData.contents);
    var type = String(evt.type || '');
    if (type.indexOf('email.') !== 0) return text_('ignored');
    var data = evt.data || {};
    var emailId = String(data.email_id || '');
    var when = new Date(evt.created_at || data.created_at || Date.now());
    var key = type + '|' + emailId + '|' + (evt.created_at || '');
    var status = EVENT_TO_STATUS[type.replace('email.', '')];
    var to = Array.isArray(data.to) ? data.to : parseEmails_(data.to);
    var link = data.click && data.click.link ? data.click.link : '';

    withLock_(function () {
      var ev = SpreadsheetApp.getActive().getSheetByName(SH.EVENTS);
      var evHead = headerMap_(ev);
      var keyCol = evHead['event_key'];
      if (ev.getLastRow() > 1 && ev.getRange(2, keyCol, ev.getLastRow() - 1, 1).createTextFinder(key).matchEntireCell(true).findNext()) return; // duplicate delivery
      var out = readTable_(SH.OUT);
      var row = null;
      for (var i = 0; i < out.rows.length; i++) if (String(out.rows[i].get('resend_id')) === emailId) { row = out.rows[i]; break; }
      var rec = {
        event_at: when, event_type: type, recipient: to.join(', '), resend_id: emailId,
        outreach_id: row ? row.get('outreach_id') : '', lead_id: row ? row.get('lead_id') : '',
        link: link, event_key: key, source: 'webhook'
      };
      appendObjects_(ev, evHead, [rec]);
      if (row && status) {
        applyEventToRow_(row, status, when, to, true);
        recalcLeads_();
      }
    });
    return text_('ok');
  } catch (err) {
    console.error(err);
    return text_('error');
  }
}
function doGet() { return text_('Leads & Outreach OS webhook is running.'); }
function text_(s) { return ContentService.createTextOutput(s); }

// ───────────────────────── FOLLOW-UPS ─────────────────────────
function createFollowUps_() {
  return withLock_(function () {
    var s = getSettings_();
    var tzSheet = SpreadsheetApp.getActive().getSpreadsheetTimeZone();
    var today = Utilities.formatDate(new Date(), tzSheet, 'yyyy-MM-dd');
    var maxTouches = Number(s.max_touches) || 3;
    var leads = readTable_(SH.LEADS);
    var outSheet = SpreadsheetApp.getActive().getSheetByName(SH.OUT);
    var out = readTable_(SH.OUT);
    var suppressed = getSuppressedSet_();
    var byLead = groupBy_(out.rows, 'lead_id');
    var nextId = nextOutreachNumber_(out);
    var created = [], skippedNoAddr = 0;

    leads.rows.forEach(function (l) {
      if (FOLLOWUP_STAGES.indexOf(l.get('stage')) < 0) return;
      var nf = l.get('next_follow_up');
      if (!(nf instanceof Date) || Utilities.formatDate(nf, tzSheet, 'yyyy-MM-dd') > today) return;
      var rows = byLead[String(l.get('lead_id'))] || [];
      if (rows.some(function (r) { return PENDING_STATUSES.indexOf(r.get('status')) >= 0; })) return;
      var sentRows = rows.filter(function (r) { return r.get('resend_id'); });
      if (!sentRows.length || sentRows.length >= maxTouches) return;
      var prev = sentRows.sort(function (a, b) { return Number(b.get('step')) - Number(a.get('step')) || b.get('sent_at') - a.get('sent_at'); })[0];
      var to = parseEmails_(prev.get('to')).filter(function (a) { return !suppressed[a.toLowerCase()]; });
      if (!to.length) { skippedNoAddr++; return; }
      var vars = {
        prev_subject: String(prev.get('subject')), business_name: String(l.get('business_name')),
        category: String(l.get('category') || ''), city: String(l.get('city') || '')
      };
      created.push({
        outreach_id: 'OUT-' + pad_(nextId++, 5), lead_id: l.get('lead_id'), business_name: l.get('business_name'),
        campaign: prev.get('campaign') || l.get('campaign'), step: (Number(prev.get('step')) || 1) + 1,
        status: s.auto_approve_followups === true ? 'Approved' : 'Draft', to: to.join(', '),
        subject: fillTemplate_(String(s.followup_subject || '{{prev_subject}}'), vars, false),
        html: fillTemplate_(String(s.followup_html || ''), vars, true),
        error: String(s.followup_html || '').trim() ? '' : 'followup_html in Settings is empty — write the body',
        created_at: new Date()
      });
    });
    if (created.length) appendObjects_(outSheet, out.head, created);
    recalcLeads_();
    return { summary: 'Follow-up rows created: ' + created.length + (skippedNoAddr ? ' · skipped (no usable address): ' + skippedNoAddr : '') + '.' };
  });
}

// ───────────────────────── DRAFT ROWS FOR SELECTED LEADS ─────────────────────────
function createDraftRows_(rowNums) {
  var s = getSettings_();
  var leads = readTable_(SH.LEADS);
  var outSheet = SpreadsheetApp.getActive().getSheetByName(SH.OUT);
  var out = readTable_(SH.OUT);
  var byLead = groupBy_(out.rows, 'lead_id');
  var suppressed = getSuppressedSet_();
  var nextId = nextOutreachNumber_(out);
  var created = [], skipped = [];
  rowNums.sort(function (a, b) { return a - b; }).forEach(function (rn) {
    var l = leads.byRow[rn];
    if (!l || !l.get('lead_id')) return;
    var name = l.get('business_name');
    var existing = (byLead[String(l.get('lead_id'))] || []).filter(function (r) { return ['Skipped', 'Cancelled', 'Failed'].indexOf(r.get('status')) < 0; });
    if (existing.length) { skipped.push(name + ' (already has an outreach row)'); return; }
    if (MANUAL_STAGES.indexOf(l.get('stage')) >= 0) { skipped.push(name + ' (stage ' + l.get('stage') + ')'); return; }
    var to = parseEmails_(l.get('emails')).filter(function (a) { return EMAIL_RE.test(a) && !JUNK_RE.test(a) && !suppressed[a.toLowerCase()]; });
    created.push({
      outreach_id: 'OUT-' + pad_(nextId++, 5), lead_id: l.get('lead_id'), business_name: name,
      campaign: l.get('campaign') || s.default_campaign, step: 1, status: 'Draft', to: to.length ? to[0] : '',
      subject: '', html: '', error: to.length ? '' : 'No email on this lead — add one in "to"', created_at: new Date()
    });
  });
  if (created.length) appendObjects_(outSheet, out.head, created);
  recalcLeads_();
  return { summary: 'Draft rows created: ' + created.length + '. Write subject + html in Outreach, then set status to Approved.' +
    (skipped.length ? '\n\nSkipped:\n• ' + skipped.join('\n• ') : '') };
}

// ───────────────────────── IMPORT ─────────────────────────
function processImport_() {
  return withLock_(function () {
    var s = getSettings_();
    var imp = readTable_(SH.IMPORT);
    var leadsSheet = SpreadsheetApp.getActive().getSheetByName(SH.LEADS);
    var leads = readTable_(SH.LEADS);
    var byPlace = {}, byNameCity = {}, byEmail = {}, maxId = 0;
    leads.rows.forEach(function (l) {
      var id = Number(l.get('lead_id')) || 0; if (id > maxId) maxId = id;
      if (l.get('place_id')) byPlace[String(l.get('place_id'))] = id;
      byNameCity[normKey_(l.get('business_name'), l.get('city'))] = id;
      parseEmails_(l.get('emails')).forEach(function (a) { byEmail[a.toLowerCase()] = id; });
    });
    var newLeads = [], imported = 0, dups = 0;
    imp.rows.forEach(function (r) {
      if (!String(r.get('business_name')).trim() || String(r.get('import_status')).trim()) return;
      var website = fixHyphens_(r.get('website'));
      var maps = fixHyphens_(r.get('maps_url'));
      var place = fixHyphens_(r.get('place_id')) || ((maps.match(/query_place_id=([^&]+)/) || [])[1] || '');
      var name = String(r.get('business_name')).trim();
      var city = String(r.get('city') || '').trim();
      var dupId = (place && byPlace[place]) || byNameCity[normKey_(name, city)];
      if (dupId) { r.set('import_status', 'Duplicate of lead ' + dupId + ' — not imported'); dups++; return; }
      var emails = [];
      parseEmails_(r.get('emails')).forEach(function (a) {
        if (EMAIL_RE.test(a) && !JUNK_RE.test(a) && emails.map(lower_).indexOf(a.toLowerCase()) < 0) emails.push(a);
      });
      var shared = emails.map(function (a) { return byEmail[a.toLowerCase()]; }).filter(Boolean);
      var id = ++maxId;
      newLeads.push({
        lead_id: id, business_name: name, category: String(r.get('category') || '').trim(), city: city,
        stage: emails.length ? 'New' : 'No Email', emails: emails.join(', '), website: website,
        phone: String(r.get('phone') || '').replace(/(\d),(\d)/g, '$1-$2'),
        rating: r.get('rating') === '' ? '' : Number(r.get('rating')),
        reviews: r.get('reviews') === '' ? '' : Number(r.get('reviews')),
        campaign: String(r.get('campaign') || '').trim() || s.default_campaign, touches: 0, last_contacted: '', next_follow_up: '',
        notes: String(r.get('notes') || ''), address: String(r.get('address') || ''), state: String(r.get('state') || ''),
        country: String(r.get('country') || ''), maps_url: maps, place_id: place, domain: domainOf_(website),
        source: 'Apify · Google Maps', added_at: Utilities.formatDate(new Date(), SpreadsheetApp.getActive().getSpreadsheetTimeZone(), 'yyyy-MM-dd')
      });
      if (place) byPlace[place] = id;
      byNameCity[normKey_(name, city)] = id;
      emails.forEach(function (a) { byEmail[a.toLowerCase()] = id; });
      r.set('import_status', 'Imported as lead ' + id + (shared.length ? ' (shares an email with lead ' + shared.join('/') + ')' : ''));
      imported++;
    });
    if (newLeads.length) appendObjects_(leadsSheet, leads.head, newLeads);
    return { summary: 'Imported: ' + imported + ' · Duplicates skipped: ' + dups + '.' };
  });
}

// ───────────────────────── LEAD STAGE ENGINE ─────────────────────────
/** Recomputes stage / touches / last_contacted / next_follow_up for every lead. Returns cells changed. */
function recalcLeads_() {
  var s = getSettings_();
  var tzSheet = SpreadsheetApp.getActive().getSpreadsheetTimeZone();
  var gaps = String(s.follow_up_gaps_days || '3').split(/[,;\s]+/).map(Number).filter(function (n) { return n > 0; });
  if (!gaps.length) gaps = [3];
  var maxTouches = Number(s.max_touches) || 3;
  var leads = readTable_(SH.LEADS);
  var out = readTable_(SH.OUT);
  var byLead = groupBy_(out.rows, 'lead_id');
  var changes = 0;

  leads.rows.forEach(function (l) {
    if (!l.get('lead_id')) return;
    var rows = byLead[String(l.get('lead_id'))] || [];
    var calc = computeLead_(rows.map(function (r) {
      return { status: String(r.get('status')), sent: !!r.get('resend_id'), sent_at: r.get('sent_at') };
    }), String(l.get('stage')), parseEmails_(l.get('emails')).length > 0, gaps, maxTouches);

    var lastStr = calc.last instanceof Date ? calc.last.getTime() : '';
    var curLast = l.get('last_contacted') instanceof Date ? l.get('last_contacted').getTime() : '';
    var nf = '';
    if (calc.followGapDays !== null && calc.last instanceof Date) {
      var d = new Date(calc.last.getTime() + calc.followGapDays * 86400000);
      nf = Utilities.formatDate(d, tzSheet, 'yyyy-MM-dd');
    }
    var curNf = l.get('next_follow_up') instanceof Date ? Utilities.formatDate(l.get('next_follow_up'), tzSheet, 'yyyy-MM-dd') : String(l.get('next_follow_up') || '');

    if (calc.stage !== l.get('stage')) { l.set('stage', calc.stage); changes++; }
    if (Number(l.get('touches') || 0) !== calc.touches) { l.set('touches', calc.touches); changes++; }
    if (lastStr !== curLast) { l.set('last_contacted', calc.last || ''); changes++; }
    if (nf !== curNf) { l.set('next_follow_up', nf); changes++; }
  });
  return changes;
}

/** Pure lead calculation (also unit-tested). rows: [{status, sent, sent_at}] */
function computeLead_(rows, curStage, hasEmail, gaps, maxTouches) {
  var sent = rows.filter(function (r) { return r.sent; });
  var pending = rows.some(function (r) { return PENDING_STATUSES.indexOf(r.status) >= 0; });
  var last = null;
  sent.forEach(function (r) { if (r.sent_at instanceof Date && (!last || r.sent_at > last)) last = r.sent_at; });
  var stage;
  if (sent.some(function (r) { return r.status === 'Complained'; })) stage = 'Do Not Contact';
  else if (MANUAL_STAGES.indexOf(curStage) >= 0) stage = curStage;
  else if (sent.length) {
    var st = sent.map(function (r) { return r.status; });
    if (st.indexOf('Clicked') >= 0) stage = 'Clicked';
    else if (st.indexOf('Opened') >= 0) stage = 'Opened';
    else if (st.some(function (x) { return BAD_STATUSES.indexOf(x) < 0; })) stage = 'Contacted';
    else stage = 'Bounced';
  } else stage = pending ? 'Drafted' : (hasEmail ? 'New' : 'No Email');

  var gap = null;
  if (FOLLOWUP_STAGES.indexOf(stage) >= 0 && sent.length < maxTouches && !pending && last) {
    gap = gaps[Math.min(sent.length - 1, gaps.length - 1)];
  }
  return { stage: stage, touches: sent.length, last: last, followGapDays: gap };
}

// ───────────────────────── table helpers ─────────────────────────
function readTable_(name) {
  var sheet = SpreadsheetApp.getActive().getSheetByName(name);
  if (!sheet) throw new Error('Missing tab: ' + name);
  var head = headerMap_(sheet);
  var lastRow = sheet.getLastRow();
  var lastCol = sheet.getLastColumn();
  var values = lastRow > 1 ? sheet.getRange(2, 1, lastRow - 1, lastCol).getValues() : [];
  var rows = [], byRow = {};
  values.forEach(function (v, i) {
    if (v.every(function (c) { return c === '' || c === null; })) return;
    var rowNum = i + 2;
    var row = {
      rowNum: rowNum,
      get: function (col) { var c = head[col]; if (!c) throw new Error('Column "' + col + '" not found in ' + name); return v[c - 1]; },
      set: function (col, val) {
        var c = head[col]; if (!c) throw new Error('Column "' + col + '" not found in ' + name);
        v[c - 1] = val; sheet.getRange(rowNum, c).setValue(val);
      }
    };
    rows.push(row); byRow[rowNum] = row;
  });
  return { sheet: sheet, head: head, rows: rows, byRow: byRow };
}
function headerMap_(sheet) {
  var h = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  var m = {}; h.forEach(function (name, i) { if (name !== '') m[String(name).trim()] = i + 1; });
  return m;
}
function appendObjects_(sheet, head, objs) {
  var width = Math.max.apply(null, Object.keys(head).map(function (k) { return head[k]; }));
  var data = objs.map(function (o) {
    var row = new Array(width).fill('');
    Object.keys(o).forEach(function (k) { if (head[k]) row[head[k] - 1] = (o[k] === null || o[k] === undefined) ? '' : o[k]; });
    return row;
  });
  // first empty row after the last row that has an id in column A (banding/validation reach far below data)
  var colA = sheet.getRange(1, 1, Math.max(sheet.getLastRow(), 1), 1).getValues();
  var last = colA.length; while (last > 1 && (colA[last - 1][0] === '' || colA[last - 1][0] === null)) last--;
  var start = last + 1;
  if (start + data.length - 1 > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), start + data.length - 1 - sheet.getMaxRows() + 500);
  sheet.getRange(start, 1, data.length, width).setValues(data);
}
function indexBy_(table, col) { var m = {}; table.rows.forEach(function (r) { m[String(r.get(col))] = r; }); return m; }
function groupBy_(rows, col) { var m = {}; rows.forEach(function (r) { var k = String(r.get(col)); (m[k] = m[k] || []).push(r); }); return m; }
function countRowsWithStatus_(st) { return readTable_(SH.OUT).rows.filter(function (r) { return r.get('status') === st; }).length; }
function nextOutreachNumber_(out) {
  var max = 0;
  out.rows.forEach(function (r) { var m = String(r.get('outreach_id')).match(/(\d+)$/); if (m) max = Math.max(max, Number(m[1])); });
  return max + 1;
}

// ───────────────────────── settings / suppression ─────────────────────────
function getSettings_() {
  var sh = SpreadsheetApp.getActive().getSheetByName(SH.SETTINGS);
  var vals = sh.getRange(2, 1, Math.max(sh.getLastRow() - 1, 1), 2).getValues();
  var s = {}; vals.forEach(function (r) { if (r[0]) s[String(r[0]).trim()] = r[1]; });
  return s;
}
function setSetting_(key, value) {
  var sh = SpreadsheetApp.getActive().getSheetByName(SH.SETTINGS);
  var keys = sh.getRange(2, 1, Math.max(sh.getLastRow() - 1, 1), 1).getValues();
  for (var i = 0; i < keys.length; i++) if (String(keys[i][0]).trim() === key) { sh.getRange(i + 2, 2).setValue(value); return; }
  sh.appendRow([key, value, '']);
}
function getSuppressedSet_() {
  var t = readTable_(SH.SUPP); var m = {};
  t.rows.forEach(function (r) { var e = String(r.get('email')).trim().toLowerCase(); if (e) m[e] = true; });
  return m;
}
function addSuppression_(email, reason, note) {
  email = String(email || '').trim(); if (!email) return;
  var set = getSuppressedSet_(); if (set[email.toLowerCase()]) return;
  var sh = SpreadsheetApp.getActive().getSheetByName(SH.SUPP);
  appendObjects_(sh, headerMap_(sh), [{ email: email, reason: reason, added_at: new Date(), note: note || '' }]);
}
function ensureWebhookToken_() {
  var props = PropertiesService.getScriptProperties();
  var t = props.getProperty('WEBHOOK_TOKEN');
  if (!t) { t = Utilities.getUuid().replace(/-/g, ''); props.setProperty('WEBHOOK_TOKEN', t); }
  setSetting_('webhook_token', t.slice(0, 6) + '…(stored securely)');
  return t;
}

// ───────────────────────── Resend HTTP ─────────────────────────
function getApiKey_() { return PropertiesService.getScriptProperties().getProperty('RESEND_API_KEY'); }
function resendRequest_(method, path, body, extraHeaders) {
  var key = getApiKey_();
  if (!key) return { code: 0, message: 'No API key set', json: null };
  var headers = { Authorization: 'Bearer ' + key };
  Object.keys(extraHeaders || {}).forEach(function (k) { headers[k] = extraHeaders[k]; });
  var params = { method: method, headers: headers, muteHttpExceptions: true };
  if (body) { params.contentType = 'application/json'; params.payload = JSON.stringify(body); }
  var resp;
  try { resp = UrlFetchApp.fetch(RESEND + path, params); }
  catch (e) { return { code: -1, message: String(e), json: null }; }
  var code = resp.getResponseCode(), json = null;
  try { json = JSON.parse(resp.getContentText()); } catch (e) { json = null; }
  var msg = json && (json.message || json.error || json.name) ? String(json.message || json.error || json.name) : resp.getContentText().slice(0, 300);
  return { code: code, json: json, message: msg };
}

// ───────────────────────── small utilities ─────────────────────────
function withLock_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return { summary: 'Another automation is running — try again in a minute.' };
  try { return fn(); } finally { lock.releaseLock(); }
}
/** Reads scheduled_for as a real date or as text like 2026-12-17T09:00:00.000Z. null = empty, false = unreadable. */
function toDate_(v) {
  if (v instanceof Date) return v;
  var s = String(v || '').replace(/^'/, '').trim();
  if (!s) return null;
  var d = new Date(s);
  return isNaN(d.getTime()) ? false : d;
}
function parseEmails_(v) { return String(v || '').split(/[,;\s]+/).map(function (a) { return a.trim(); }).filter(Boolean); }
function lower_(a) { return String(a).toLowerCase(); }
function fixHyphens_(v) { return String(v || '').trim().replace(/(\S),(?=\S)/g, '$1-'); }
function domainOf_(url) { return String(url || '').toLowerCase().replace(/^https?:\/\//, '').split('/')[0].replace(/^www\./, ''); }
function normKey_(name, city) { return String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '') + '|' + String(city || '').toLowerCase().trim(); }
function tagValue_(v) { return String(v).replace(/[^A-Za-z0-9_\-]/g, '_').slice(0, 256) || 'none'; }
function pad_(n, w) { var s = String(n); while (s.length < w) s = '0' + s; return s; }
function escapeHtml_(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
function fillTemplate_(tpl, vars, isHtml) {
  return String(tpl).replace(/\{\{\s*(\w+)\s*\}\}/g, function (m, k) {
    if (!(k in vars)) return m;
    return isHtml ? escapeHtml_(vars[k]) : String(vars[k]);
  });
}
function inSendWindow_(now, tz, days, startHour, endHour) {
  var dayNames = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  var dow = dayNames[Number(Utilities.formatDate(now, tz, 'u')) - 1];
  var allowed = String(days || 'Mon,Tue,Wed,Thu,Fri').split(/[,;\s]+/).map(function (d) { return d.slice(0, 3).toLowerCase(); });
  if (allowed.indexOf(dow.toLowerCase()) < 0) return false;
  var h = Number(Utilities.formatDate(now, tz, 'H'));
  var a = Number(startHour), b = Number(endHour);
  if (isNaN(a)) a = 9; if (isNaN(b)) b = 17;
  return h >= a && h < b;
}
function removeTriggers_() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (['triggerSend', 'triggerSync', 'triggerDaily'].indexOf(t.getHandlerFunction()) >= 0) ScriptApp.deleteTrigger(t);
  });
}

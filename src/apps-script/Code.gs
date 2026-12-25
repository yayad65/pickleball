/**
 * Get Pickled RSVP
 * Lives inside a Google Sheet in Yasser's Gmail account.
 *  - The pickleball app sends the regular players (with emails) and the game days here.
 *  - Before each game day it asks Yasser to approve, then emails players a one-tap reply link. Anyone who hasn't
 *    replied gets a follow-up and two reminders. The day and hour of each email come from the app (Setup > Emails);
 *    until the app sends them it works the old way: invite at 10 AM the day before, reminders at 3 PM and 6 PM.
 *  - Yasser gets a summary the evening before the game (6 PM, or with the last reminder if that is later).
 *  - Nothing goes to players until Yasser approves that game day.
 *  - Each email can be turned off (Settings tab, or the app's Emails switches + Update sheet).
 *  - Test mode (on at first) sends every player email to Yasser instead.
 *  - Scorekeeper: when Yasser can't be there, the app sends that day's players and rounds here and gets a link
 *    for a stand-in. The stand-in's scores are saved in the Keeper tab and the app loads them afterwards.
 */
var TZ = 'America/New_York';
var TABS = {
  Settings: [['Setting', 'Value']],
  Players: [['Name', 'Email', 'Token', 'Active', 'Game days']],
  Days: [['Date', 'Approved', 'Approval asked', 'Invite sent', 'Reminder 1 sent', 'Reminder 2 sent', 'Summary sent', 'Follow-up sent']],
  Replies: [['Date', 'Token', 'Name', 'Answer', 'When']],
  Marked: [['Date', 'Name', 'Status', 'Sub for']],
  Log: [['When', 'What', 'To', 'Subject']]
};
var DEFAULTS = [
  ['Event name', 'Wed 7AM Get Pickled'],
  ['Your name', 'Yasser'],
  ['Your email', ''],
  ['Start time', '7:00 AM'],
  ['Courts', 2],
  ['Reply page', 'https://yayad65.github.io/pickleball/rsvp.html'],
  ['Test mode (all emails go to you)', 'TRUE'],
  ['Ask me to approve at (hour)', 8],
  ['Invite at (hour)', 10],
  ['First reminder at (hour)', 15],
  ['Second reminder and summary at (hour)', 18],
  ['Send invites', 'TRUE'],
  ['Send reminders', 'TRUE'],
  ['Web app URL', ''],
  ['App connection code', '(appears after you deploy the web app)']
];

/* ---------- one-time setup ---------- */
function setup() {
  var ss = SpreadsheetApp.getActive();
  Object.keys(TABS).forEach(function (name) {
    var sh = ss.getSheetByName(name) || ss.insertSheet(name);
    if (sh.getLastRow() === 0) { sh.appendRow(TABS[name][0]); sh.getRange(1, 1, 1, TABS[name][0].length).setFontWeight('bold'); sh.setFrozenRows(1); }
  });
  var st = ss.getSheetByName('Settings'), have = st.getDataRange().getValues().map(function (r) { return r[0]; });
  DEFAULTS.forEach(function (d) { if (have.indexOf(d[0]) < 0) st.appendRow(d); });
  if (!setting('Your email')) setSetting('Your email', Session.getEffectiveUser().getEmail());
  var first = ss.getSheets()[0]; if (first.getName() === 'Sheet1' && first.getLastRow() === 0) ss.deleteSheet(first);
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('KEY')) props.setProperty('KEY', Utilities.getUuid().replace(/-/g, ''));
  ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('tick').timeBased().everyMinutes(15).create();
  refreshConnectionCode();
  st.autoResizeColumns(1, 2);
}
function onOpen() {
  SpreadsheetApp.getUi().createMenu('Get Pickled')
    .addItem('Show app connection code', 'showConnectionCode')
    .addItem('Send me a test email now', 'sendTestNow')
    .addToUi();
}
/* The real web app address. Google's own getUrl() can return a preview address that only works for you,
   so the address the app connects with (or one pasted into Settings) is used instead. */
var URL_RE = /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/;
function webUrl() {
  var s = String(setting('Web app URL') || '').trim(); if (URL_RE.test(s)) return s;
  return '';
}
function refreshConnectionCode() {
  var url = webUrl();
  setSetting('App connection code', url ? url + '?k=' + key() : 'Copy the Web app URL from Deploy > Manage deployments, paste it in "Web app URL" above, then use Get Pickled > Show app connection code');
  return url ? url + '?k=' + key() : '';
}
function showConnectionCode() {
  var code = refreshConnectionCode();
  SpreadsheetApp.getUi().alert(code ? 'Paste this into the app (Setup > Players > Email invites):\n\n' + code
    : 'First copy the Web app URL: in Apps Script choose Deploy > Manage deployments and click Copy under Web app URL. Paste it into the Settings tab next to "Web app URL", then choose this menu item again.');
}

/* ---------- settings and sheet helpers ---------- */
function key() { return PropertiesService.getScriptProperties().getProperty('KEY'); }
function sheet(n) { return SpreadsheetApp.getActive().getSheetByName(n); }
function setting(label) {
  var rows = sheet('Settings').getDataRange().getValues();
  for (var i = 1; i < rows.length; i++) if (rows[i][0] === label) return rows[i][1];
  return '';
}
function setSetting(label, value) {
  var sh = sheet('Settings'), rows = sh.getDataRange().getValues();
  for (var i = 1; i < rows.length; i++) if (rows[i][0] === label) { sh.getRange(i + 1, 2).setValue(value); return; }
  sh.appendRow([label, value]);
}
/* Sheets turns "7:00 AM" into a time value; show it as plain text again. */
function startTime() {
  var v = setting('Start time');
  if (v instanceof Date) return Utilities.formatDate(v, SpreadsheetApp.getActive().getSpreadsheetTimeZone() || TZ, 'h:mm a');
  return String(v || '').replace(/^'/, '');
}
function isOn(label) { var v = String(setting(label)).toUpperCase(); return v !== 'FALSE' && v !== 'NO' && v !== 'OFF' && v !== '0'; }
function testMode() { var v = String(setting('Test mode (all emails go to you)')).toUpperCase(); return v !== 'FALSE' && v !== 'NO' && v !== 'OFF'; }
function me() { return String(setting('Your email') || Session.getEffectiveUser().getEmail()); }
function iso(d) { return Utilities.formatDate(d, TZ, 'yyyy-MM-dd'); }
function cellISO(v) { return v instanceof Date ? iso(v) : String(v).replace(/^'/, '').slice(0, 10); }
function nowNY() { var n = new Date(); return { date: iso(n), hour: +Utilities.formatDate(n, TZ, 'H'), stamp: Utilities.formatDate(n, TZ, 'yyyy-MM-dd HH:mm') }; }
function addDays(isoDate, n) { var p = isoDate.split('-').map(Number); var d = new Date(Date.UTC(p[0], p[1] - 1, p[2] + n, 12)); return d.toISOString().slice(0, 10); }
function niceDate(isoDate, opts) {
  var p = isoDate.split('-').map(Number), d = new Date(Date.UTC(p[0], p[1] - 1, p[2], 12));
  var days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  var mons = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  if (opts === 'short') return days[d.getUTCDay()].slice(0, 3) + ', ' + mons[d.getUTCMonth()].slice(0, 3) + ' ' + d.getUTCDate();
  return days[d.getUTCDay()] + ', ' + mons[d.getUTCMonth()] + ' ' + d.getUTCDate();
}
function players() {
  var rows = sheet('Players').getDataRange().getValues().slice(1);
  return rows.map(function (r, i) { return { row: i + 2, name: String(r[0]).trim(), email: String(r[1]).trim(), token: String(r[2]), active: String(r[3]).toUpperCase() !== 'FALSE',
      days: (r[4] instanceof Date ? cellISO(r[4]) : String(r[4] || '').replace(/^'/, '')).split(',').map(function (x) { return x.trim(); }).filter(Boolean) }; })
    .filter(function (p) { return p.name; });
}
/* A player belongs to a game day when that day is in their "Game days" (their session's days). Blank = every day. */
function onDay(p, d) { return !d || !p.days || !p.days.length || p.days.indexOf(d) >= 0; }
function activePlayers(d) { return players().filter(function (p) { return p.active && p.email && onDay(p, d); }); }
function gameDates() { return sheet('Days').getDataRange().getValues().slice(1).map(function (r) { return cellISO(r[0]); }).filter(Boolean); }
function dayState(d) {
  var sh = sheet('Days'), rows = sh.getDataRange().getValues();
  for (var i = 1; i < rows.length; i++) if (cellISO(rows[i][0]) === d) {
    return { row: i + 1, approved: String(rows[i][1] || ''), asked: rows[i][2], invite: rows[i][3], rem1: rows[i][4], rem2: rows[i][5], summary: rows[i][6], follow: rows[i][7] || '' };
  }
  return null;
}
function markDay(d, col, value) { var s = dayState(d); if (!s) return; if (col === COL.follow) sheet('Days').getRange(1, col).setValue('Follow-up sent'); sheet('Days').getRange(s.row, col).setValue(value); }
var COL = { approved: 2, asked: 3, invite: 4, rem1: 5, rem2: 6, summary: 7, follow: 8 };
function replies(d) {
  var out = {};
  sheet('Replies').getDataRange().getValues().slice(1).forEach(function (r) { if (cellISO(r[0]) === d) out[String(r[1])] = String(r[3]); });
  return out;
}
function marks(d) {
  var out = {}, subs = [], yes = {};
  var sh = sheet('Marked'); if (!sh) return { out: out, subs: subs, yes: yes };
  sh.getDataRange().getValues().slice(1).forEach(function (r) {
    if (cellISO(r[0]) !== d) return;
    if (String(r[2]) === 'out') out[String(r[1])] = true;
    else if (String(r[2]) === 'in') yes[String(r[1])] = true;
    else if (String(r[2]) === 'sub') subs.push({ name: String(r[1]), forName: String(r[3] || '') });
  });
  return { out: out, subs: subs, yes: yes };
}
function tellChange(p, d, before, now) {
  var ev = String(setting('Event name')), word = function (x) { return x === 'in' ? 'coming' : 'not coming'; };
  var html = wrap('<p><b>' + esc(p.name) + '</b> changed their answer for <b>' + esc(niceDate(d)) + '</b>:</p>' +
    '<p style="font-size:20px"><span style="color:#5C6378;text-decoration:line-through">' + word(before) + '</span> &rarr; <b style="color:' + (now === 'in' ? '#1C5A40' : '#7A1F45') + '">' + word(now) + '</b></p>' +
    '<p>Where things stand now:</p>' + summaryHTML(d) + button(adminLink('day', d), 'Open the replies page'));
  MailApp.sendEmail({ to: me(), subject: p.name + ' changed to ' + word(now) + ' for ' + ev + ' (' + niceDate(d, 'short') + ')', htmlBody: html, name: String(setting('Your name') || 'Yasser') });
  log('change alert', me(), p.name + ': ' + before + ' -> ' + now + ' (' + d + ')');
}
function log(what, to, subject) { sheet('Log').appendRow([nowNY().stamp, what, to, subject]); }
function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
function first(name) { return String(name).split(/\s+/)[0]; }
function hourText(h) { h = +h; return (h % 12 || 12) + ' ' + (h < 12 ? 'AM' : 'PM'); }
function scriptId() { var m = webUrl().match(/\/s\/([^/]+)\//); return m ? m[1] : ''; }
function replyLink(token, d) { return setting('Reply page') + '?s=' + encodeURIComponent(scriptId()) + '&t=' + encodeURIComponent(token) + '&d=' + d; }
function adminLink(view, d) { return webUrl() + '?k=' + key() + (view ? '&view=' + view : '') + (d ? '&d=' + d : ''); }

/* ---------- when each email goes out ----------
   Every email has: on or off, how many days before the game, and the hour. Missing settings mean the old way. */
function numSet(label, dflt) { var v = setting(label); return v === '' || v === null || isNaN(+v) ? dflt : +v; }
function flag(label, dflt) { var v = setting(label); return v === '' || v === null ? dflt : isOn(label); }
var KINDS = ['invite', 'follow', 'rem1', 'rem2'];
function schedule() {
  var rem = isOn('Send reminders');
  return {
    invite: { on: isOn('Send invites'), days: numSet('First email: days before', 1), hour: numSet('Invite at (hour)', 10) },
    follow: { on: flag('Send follow-up', false), days: numSet('Follow-up: days before', 1), hour: numSet('Follow-up at (hour)', 10) },
    rem1: { on: rem && flag('Send first reminder', true), days: numSet('First reminder: days before', 1), hour: numSet('First reminder at (hour)', 15) },
    rem2: { on: rem && flag('Send last reminder', true), days: numSet('Last reminder: days before', 1), hour: numSet('Second reminder and summary at (hour)', 18) }
  };
}
function pad2(n) { return (n < 10 ? '0' : '') + n; }
function dueAt(d, x) { return addDays(d, -x.days) + ' ' + pad2(x.hour) + ':00'; }
function stampOf(v) { return !v ? '' : v instanceof Date ? Utilities.formatDate(v, TZ, 'yyyy-MM-dd HH:mm') : String(v).replace(/^'/, ''); }
function daysTo(d) { return Math.round((Date.parse(d + 'T12:00:00Z') - Date.parse(nowNY().date + 'T12:00:00Z')) / 864e5); }
function weekday(isoDate) { return niceDate(isoDate).split(',')[0]; }
/* "tomorrow", or "on Wednesday" when the game is further away */
function whenWord(d) { var n = daysTo(d); return n === 0 ? 'today' : n === 1 ? 'tomorrow' : 'on ' + weekday(d); }
function slotText(d, x) { return weekday(addDays(d, -x.days)) + ' at ' + hourText(x.hour); }
/* the emails after the first one, in time order */
function followUps(d) { var s = schedule(); return KINDS.slice(1).filter(function (k) { return s[k].on; }).map(function (k) { return { kind: k, at: dueAt(d, s[k]), text: slotText(d, s[k]) }; }).sort(function (a, b) { return a.at < b.at ? -1 : a.at > b.at ? 1 : 0; }); }
function nextAfter(d, stamp) { return followUps(d).filter(function (x) { return x.at > stamp; })[0] || null; }
function andList(a) { return a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1]; }

/* ---------- emails ---------- */
function wrap(inner) { return '<div style="font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.45;color:#1C2440;max-width:520px">' + inner + '</div>'; }
function button(href, label) { return '<p style="margin:22px 0"><a href="' + esc(href) + '" style="display:inline-block;background:#22408E;color:#FFFFFF;text-decoration:none;font-weight:bold;padding:14px 28px;border-radius:999px">' + esc(label) + '</a></p>'; }
function send(to, subject, html, what, forName) {
  var realTo = to, subj = subject, body = html;
  if (forName && testMode()) {
    realTo = me(); subj = '[Test for ' + forName + '] ' + subject;
    body = '<p style="font-family:Arial,sans-serif;font-size:13px;background:#FFF4D6;padding:8px 12px;border-radius:8px">Test mode: this would have gone to ' + esc(forName) + ' (' + esc(to) + ').</p>' + html;
  }
  MailApp.sendEmail({ to: realTo, subject: subj, htmlBody: body, name: String(setting('Your name') || 'Yasser'), replyTo: me() });
  log(what, realTo, subj);
}
function playerEmail(p, d, kind) {
  var ev = String(setting('Event name')), time = startTime(), sign = String(setting('Your name') || 'Yasser');
  var when = '<b>' + esc(niceDate(d)) + ' at ' + esc(time) + '</b>', soon = daysTo(d) === 1, w = whenWord(d);
  var subject, intro, note = '', st = dayState(d), later = p.token === 'TEST' || (st && st.approved === 'all');
  var nx = later ? (kind === 'invite' ? nextAfter(d, nowNY().stamp) : nextAfter(d, kind === 'rem2' ? '9' : p.token === 'TEST' ? dueAt(d, schedule()[kind]) : nowNY().stamp)) : null;
  var small = function (t) { return '<p style="font-size:14px;color:#5C6378">' + t + '</p>'; };
  var nxText = nx ? (nx.at.slice(0, 10) === nowNY().date ? 'today at ' + hourText(+nx.at.slice(11, 13)) : 'on ' + nx.text) : '';
  if (kind === 'invite') {
    subject = ev + ': ' + (soon ? 'tomorrow (' + niceDate(d, 'short') + ')' : niceDate(d, 'short')) + '. Are you in?';
    intro = soon ? '<p>We play tomorrow, ' + when + '. Can you make it?</p>' : '<p>Our next game is ' + when + '. Can you make it?</p>';
    if (nx) note = small('Heads up: if I don\'t hear back, you\'ll get a reminder ' + nxText + '. Replying stops them.');
  } else if (kind === 'follow') {
    subject = 'Following up: ' + ev + ' ' + w + '. Are you in?';
    intro = '<p>I haven\'t heard from you yet. Can you make it ' + w + ', ' + when + '? One tap below lets me know.</p>';
    if (nx) note = small('If I don\'t hear back, you\'ll get a reminder ' + nxText + '.');
  } else if (kind === 'rem1') {
    subject = 'Reminder: ' + ev + ' ' + w + '. Are you in?';
    intro = '<p>Just checking: can you make it ' + w + ', ' + when + '? One tap below lets me know.</p>';
    if (nx) note = small('If I don\'t hear back, you\'ll get one more reminder ' + nxText + '.');
  } else {
    subject = 'Last reminder: ' + ev + ' ' + w + '. Are you in?';
    intro = '<p>Last check for ' + (soon ? 'tomorrow, ' : '') + when + '. Please let me know so I can find a sub if needed.</p>';
  }
  var html = wrap('<p>Hi ' + esc(first(p.name)) + ',</p>' + intro + button(replyLink(p.token, d), 'Reply in one tap') + note +
    '<p style="font-size:13px;color:#5C6378">This link is just for you.</p><p>Thanks,<br>' + esc(sign) + '</p>');
  return { subject: subject, html: html };
}
function tellFailed(d, bad) {
  try { MailApp.sendEmail({ to: me(), subject: 'Couldn\'t email ' + bad.length + ' player' + (bad.length === 1 ? '' : 's') + ' for ' + niceDate(d, 'short'), name: String(setting('Your name') || 'Yasser'),
    htmlBody: wrap('<p>These emails didn\'t go out:</p><ul>' + bad.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul><p>Check the address in the app. Everyone else got theirs.</p>') }); } catch (x) {}
}
function sendBatch(d, kind) {
  var rs = replies(d), mk = marks(d), n = 0, bad = [];
  activePlayers(d).forEach(function (p) {
    if (mk.out[p.name]) return;
    if (mk.yes[p.name]) return;
    if (kind !== 'invite' && rs[p.token]) return;
    try { var m = playerEmail(p, d, kind); send(p.email, m.subject, m.html, kind, p.name); n++; }
    catch (x) { bad.push(p.name + ' (' + p.email + ')'); try { log('not sent: ' + kind, p.email, String(x && x.message || x).slice(0, 200)); } catch (y) {} }
  });
  if (bad.length) tellFailed(d, bad);
  return n;
}
function tally(d) {
  var rs = replies(d), mk = marks(d), out = { yes: [], no: [], marked: [], none: [], subs: mk.subs, told: {} };
  players().filter(function (p) { return p.active && onDay(p, d); }).forEach(function (p) {
    if (mk.out[p.name]) { out.marked.push(p.name); return; }
    var a = rs[p.token];
    if (!a && mk.yes[p.name]) { out.yes.push(p.name); out.told[p.name] = true; return; }
    if (!p.email) return;
    (a === 'in' ? out.yes : a === 'out' ? out.no : out.none).push(p.name);
  });
  return out;
}
function summaryHTML(d) {
  var t = tally(d), courts = +setting('Courts') || 2, need = Math.max(0, courts * 4 - t.yes.length - t.subs.length);
  var line = need ? 'You need <b>' + need + ' sub' + (need > 1 ? 's' : '') + '</b> for ' + courts + ' full court' + (courts > 1 ? 's' : '') + '.' : 'You have enough for ' + courts + ' full court' + (courts > 1 ? 's' : '') + '.';
  var li = function (arr, color) { return arr.length ? arr.map(function (n) { return '<li style="color:' + color + '">' + esc(n) + '</li>'; }).join('') : '<li style="color:#5C6378">Nobody</li>'; };
  return '<p>' + line + '</p>' +
    '<p><b>Coming (' + t.yes.length + ')</b></p><ul>' + (t.yes.length ? t.yes.map(function (n) { return '<li style="color:#1C5A40">' + esc(n) + (t.told[n] ? ' <span style="color:#5C6378">(told you)</span>' : '') + '</li>'; }).join('') : li([], '')) + '</ul>' +
    (t.subs.length ? '<p><b>Subs (' + t.subs.length + ')</b></p><ul>' + t.subs.map(function (x) { return '<li style="color:#1C5A40">' + esc(x.name) + (x.forName ? ' <span style="color:#5C6378">(for ' + esc(x.forName) + ')</span>' : '') + '</li>'; }).join('') + '</ul>' : '') +
    '<p><b>Can\'t make it (' + (t.no.length + t.marked.length) + ')</b></p><ul>' + li(t.no, '#7A1F45').replace('<li style="color:#5C6378">Nobody</li>', t.marked.length ? '' : '<li style="color:#5C6378">Nobody</li>') + t.marked.map(function (n) { return '<li style="color:#7A1F45">' + esc(n) + ' <span style="color:#5C6378">(you marked)</span></li>'; }).join('') + '</ul>' +
    '<p><b>No reply (' + t.none.length + ')</b></p><ul>' + li(t.none, '#6B5200') + '</ul>';
}
function sendSummary(d) {
  var ev = String(setting('Event name'));
  MailApp.sendEmail({ to: me(), subject: ev + (daysTo(d) === 1 ? ' tomorrow' : '') + ' (' + niceDate(d, 'short') + '): who\'s coming', name: String(setting('Your name') || 'Yasser'),
    htmlBody: wrap('<p>Replies for <b>' + esc(niceDate(d)) + '</b>:</p>' + summaryHTML(d) + button(adminLink('day', d), 'Open the replies page')) });
  log('summary', me(), 'Summary ' + d);
}
function askApproval(d) {
  var ev = String(setting('Event name')), ps = activePlayers(d);
  var missing = players().filter(function (p) { return p.active && !p.email && onDay(p, d); }).map(function (p) { return p.name; });
  var sc = schedule(), fu = followUps(d), firstAt = dueAt(d, sc.invite) > nowNY().stamp ? 'on ' + slotText(d, sc.invite) : 'right away';
  var html = wrap('<p>' + (daysTo(d) === 1 ? 'Tomorrow is' : 'Coming up:') + ' <b>' + esc(ev) + '</b>, ' + esc(niceDate(d)) + '.</p>' +
    '<p>Nothing has been sent yet. Approve to email ' + ps.length + ' player' + (ps.length === 1 ? '' : 's') + ' the reply link ' + firstAt +
    (fu.length ? '. Anyone who hasn\'t replied hears again ' + andList(fu.map(function (x) { return 'on ' + x.text; })) : '') + '.</p>' +
    (testMode() ? '<p style="background:#FFF4D6;padding:8px 12px;border-radius:8px">Test mode is on: every email will come to you instead of the players.</p>' : '') +
    (missing.length ? '<p style="color:#7A1F45">No email for: ' + esc(missing.join(', ')) + '. They won\'t get anything.</p>' : '') +
    button(adminLink('day', d), 'Review and approve'));
  MailApp.sendEmail({ to: me(), subject: 'Approve emails for ' + ev + ' (' + niceDate(d, 'short') + ')?', htmlBody: html, name: String(setting('Your name') || 'Yasser') });
  log('approval request', me(), 'Approve ' + d);
}

/* ---------- the schedule (runs every 15 minutes) ---------- */
function tick() {
  var lock = LockService.getScriptLock(); if (!lock.tryLock(20000)) return;
  try {
    refreshConnectionCode();
    var n = nowNY();
    gameDates().filter(function (d) { var k = daysTo(d); return k >= 1 && k <= 7; }).sort().forEach(function (d) { try { tickDay(d, n); } catch (x) { try { log('problem', me(), d + ': ' + String(x && x.message || x).slice(0, 200)); } catch (y) {} } });
  } finally { lock.releaseLock(); }
}
/* one game day: ask Yasser, then the first email, then whatever reminder is due, then the summary */
function tickDay(d, n) {
  var s = dayState(d), sc = schedule(), now = n.stamp; if (!s) return;
  if (!sc.invite.on && !s.invite) {   /* first email turned off: nothing to players, but Yasser still gets his summary */
    if (s.approved !== 'skip' && !s.summary && now >= addDays(d, -1) + ' 18:00') { markDay(d, COL.summary, now); sendSummary(d); }
    return;
  }
  var askAt = addDays(d, -sc.invite.days) + ' ' + pad2(Math.max(0, Math.min(numSet('Ask me to approve at (hour)', 8), sc.invite.hour))) + ':00';
  if (!s.asked && !s.approved && now >= askAt) { askApproval(d); markDay(d, COL.asked, now); }
  var ok = s.approved === 'all' || s.approved === 'invite';
  if (ok && !s.invite && now >= dueAt(d, sc.invite)) { markDay(d, COL.invite, now); SpreadsheetApp.flush(); sendBatch(d, 'invite'); s.invite = now; }
  if (!s.invite) return;
  if (s.approved === 'all') {
    /* a reminder goes out once its time comes, but only if that time is after the last email that went out;
       so approving late, or a missed run, never sends two emails back to back */
    var last = [s.invite, s.follow, s.rem1, s.rem2].map(stampOf).sort().pop();
    var due = followUps(d).filter(function (x) { return !s[x.kind] && x.at > last && x.at <= now; }).pop();
    if (due) { markDay(d, COL[due.kind], now); SpreadsheetApp.flush(); sendBatch(d, due.kind); }
  }
  var sumAt = addDays(d, -1) + ' ' + pad2(Math.max(18, sc.rem2.on && sc.rem2.days === 1 ? sc.rem2.hour : 18)) + ':00';
  if (!s.summary && now >= sumAt) { sendSummary(d); markDay(d, COL.summary, now); }
}
function approve(k, d, scope) {
  if (k !== key()) throw new Error('Not allowed');
  if (['all', 'invite', 'skip'].indexOf(scope) < 0) throw new Error('Unknown choice');
  if (!dayState(d)) throw new Error('That game day is not on the list');
  markDay(d, COL.approved, scope);
  if (scope !== 'skip') tick();
  return dayView(d);
}
function sendTestNow(k) {
  if (k !== undefined && k !== key()) throw new Error('Not allowed');
  var today = nowNY().date, d = gameDates().filter(function (x) { return x > today; }).sort()[0] || addDays(today, 1);
  var p = { name: String(setting('Your name') || 'Yasser') + ' (test)', email: me(), token: 'TEST' };
  var sc = schedule(), kinds = KINDS.filter(function (k) { return sc[k].on; });
  kinds.forEach(function (kind) {
    var m = playerEmail(p, d, kind);
    MailApp.sendEmail({ to: me(), subject: '[Test] ' + m.subject, htmlBody: m.html, name: String(setting('Your name') || 'Yasser') });
  });
  log('test', me(), 'Test emails for ' + d);
  try { SpreadsheetApp.getActive().toast('Sent you ' + kinds.length + ' test emails.'); } catch (e) {}
  return 'Sent you ' + kinds.length + ' test email' + (kinds.length === 1 ? '' : 's') + ' for ' + niceDate(d) + '.';
}

/* ---------- scorekeeper (a stand-in keeps score when Yasser can't be there) ---------- */
var KEEPER_PAGE = 'https://yayad65.github.io/pickleball/keeper.html';
var KEEP_HEAD = ['Date', 'Token', 'Setup', 'Scores', 'Updated', 'Sent'];
function keepSheet() {
  var sh = sheet('Keeper');
  if (!sh) { sh = SpreadsheetApp.getActive().insertSheet('Keeper'); sh.appendRow(KEEP_HEAD); sh.getRange(1, 1, 1, KEEP_HEAD.length).setFontWeight('bold'); sh.setFrozenRows(1); }
  return sh;
}
function keepRow(d) {
  var sh = keepSheet(), rows = sh.getDataRange().getValues();
  for (var i = 1; i < rows.length; i++) if (cellISO(rows[i][0]) === d) return { row: i + 1, token: String(rows[i][1]), setup: String(rows[i][2] || ''), scores: String(rows[i][3] || ''), updated: rows[i][4], sent: rows[i][5] };
  return null;
}
function keeperLink(token, d) { return String(setting('Scorekeeper page') || KEEPER_PAGE) + '?s=' + encodeURIComponent(scriptId()) + '&t=' + encodeURIComponent(token) + '&d=' + d; }
function stampText(v) {
  if (!v) return '';
  if (v instanceof Date) return Utilities.formatDate(v, TZ, 'EEE, MMM d, h:mm a');
  var m = String(v).replace(/^'/, '').match(/^(\d{4}-\d{2}-\d{2}) (\d{1,2}):(\d{2})$/);
  if (!m) return String(v).replace(/^'/, '');
  var h = +m[2]; return niceDate(m[1], 'short') + ', ' + (h % 12 || 12) + ':' + m[3] + ' ' + (h < 12 ? 'AM' : 'PM');
}
function parseOr(s, dflt) { try { return s ? JSON.parse(s) : dflt; } catch (x) { return dflt; } }
function newToken() { return Utilities.getUuid().replace(/-/g, '').slice(0, 20); }
/* From the app (with the key): save that day's setup and return the link. fresh = a new link (the old one stops working). */
function keeperSet(b) {
  var d = String(b.d || ''); if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return { ok: false, error: 'Pick a game day first.' };
  var setupStr = JSON.stringify(b.setup || {}); if (setupStr.length > 45000) return { ok: false, error: 'That day is too big to send.' };
  if (!scriptId()) return { ok: false, error: 'Tap Update sheet once, then try again.' };
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    var sh = keepSheet(), r = keepRow(d), token;
    if (r && !b.fresh) { token = r.token; sh.getRange(r.row, 3).setValue(setupStr); }
    else if (r) { token = newToken(); sh.getRange(r.row, 2, 1, 5).setValues([[token, setupStr, '', '', '']]); }
    else { token = newToken(); sh.appendRow(["'" + d, token, setupStr, '', '', '']); }
    return { ok: true, date: d, link: keeperLink(token, d) };
  } finally { lock.releaseLock(); }
}
function keeperGet(b) {
  var d = String(b.d || ''), r = keepRow(d);
  if (!r) return { ok: true, date: d, exists: false };
  return { ok: true, date: d, exists: true, link: keeperLink(r.token, d), scores: parseOr(r.scores, null), updated: stampText(r.updated), sent: stampText(r.sent) };
}
function keeperRowFor(t, d) { var r = /^\d{4}-\d{2}-\d{2}$/.test(d) ? keepRow(d) : null; return r && t && r.token === t ? r : null; }
/* From the scorekeeper page (with its own token): read the day, or save the scores. */
function keeperInfo(t, d) {
  var r = keeperRowFor(t, d); if (!r) return { ok: false, error: 'This scorekeeper link isn\'t valid any more. Please ask ' + String(setting('Your name') || 'Yasser') + ' for a new one.' };
  return { ok: true, date: d, dateText: niceDate(d), event: String(setting('Event name')), organizer: String(setting('Your name') || 'Yasser'), contact: me(),
    setup: parseOr(r.setup, {}), scores: parseOr(r.scores, null), sent: stampText(r.sent) };
}
function keeperSave(b) {
  var t = String(b.t || ''), d = String(b.d || ''), r = keeperRowFor(t, d);
  if (!r) return { ok: false, error: 'This scorekeeper link isn\'t valid any more. Please ask ' + String(setting('Your name') || 'Yasser') + ' for a new one.' };
  var str = JSON.stringify(b.scores || {}); if (str.length > 45000) return { ok: false, error: 'Too much to save.' };
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  var firstSend = false;
  try {
    var sh = keepSheet(), now = "'" + nowNY().stamp;
    sh.getRange(r.row, 4, 1, 2).setValues([[str, now]]);
    if (b.sent) { firstSend = !r.sent; sh.getRange(r.row, 6).setValue(now); }
  } finally { lock.releaseLock(); }
  if (firstSend) {
    try {
      var sc = b.scores || {}, rounds = sc.rounds || [], done = rounds.filter(function (R) { return (R.games || []).length && R.games.every(function (g) { return g.tie || (g.sa != null && g.sb != null); }); }).length;
      var who = String((parseOr(r.setup, {}) || {}).keeper || 'Your scorekeeper');
      send(me(), 'Scores are in for ' + niceDate(d, 'short'), wrap('<p>' + esc(who) + ' sent the scores for <b>' + esc(niceDate(d)) + '</b>: ' + done + ' of ' + rounds.length + ' rounds have scores.</p><p>Open the app and go to <b>Setup › Emails › Scorekeeper</b> to load them.</p>'), 'scorekeeper sent');
    } catch (x) {}
  }
  return { ok: true, saved: true, sent: !!b.sent };
}

/* ---------- web app ---------- */
function json(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function findPlayer(t) { if (t === 'TEST') return { name: String(setting('Your name') || 'Yasser') + ' (test)', token: 'TEST' }; return players().filter(function (p) { return p.token === t && p.token; })[0]; }
function doGet(e) {
  var q = e.parameter || {};
  if (q.api === 'info' || q.api === 'answer') {
    var p = findPlayer(String(q.t || '')), d = String(q.d || '');
    if (!p || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return json({ ok: false, error: 'This link isn\'t valid any more. Please ask Yasser for a new one.' });
    if (p.token !== 'TEST' && gameDates().indexOf(d) < 0) return json({ ok: false, error: 'That game day isn\'t on the schedule.' });
    if (q.api === 'answer') {
      var a = q.a === 'in' ? 'in' : q.a === 'out' ? 'out' : '';
      if (!a) return json({ ok: false, error: 'Unknown answer.' });
      if (d < nowNY().date) return json({ ok: false, error: 'That game day has passed.' });
      var lock = LockService.getScriptLock(); lock.waitLock(20000);
      try {
        var sh = sheet('Replies'), rows = sh.getDataRange().getValues(), done = false, before = '';
        for (var i = 1; i < rows.length; i++) if (cellISO(rows[i][0]) === d && String(rows[i][1]) === p.token) { before = String(rows[i][3]); sh.getRange(i + 1, 4, 1, 2).setValues([[a, nowNY().stamp]]); done = true; break; }
        if (!done) sh.appendRow(["'" + d, p.token, p.name, a, nowNY().stamp]);
      } finally { lock.releaseLock(); }
      if (before && before !== a) { try { tellChange(p, d, before, a); } catch (x) {} }
    }
    return json({ ok: true, first: first(p.name), organizer: String(setting('Your name') || 'Yasser'), contact: me(), event: String(setting('Event name')), date: d, dateText: niceDate(d), time: startTime(), answer: replies(d)[p.token] || '' });
  }
  if (q.api === 'kinfo') return json(keeperInfo(String(q.t || ''), String(q.d || '')));
  if (q.k !== key()) return HtmlService.createHtmlOutput('<p style="font-family:Arial,sans-serif">Nothing to see here.</p>');
  if (q.view === 'day' && q.d) return page(dayView(String(q.d)));
  return page(homeView());
}
function doPost(e) {
  var b = {}; try { b = JSON.parse(e.postData.contents); } catch (x) { return json({ ok: false, error: 'Bad request' }); }
  if (b.api === 'ksave') return json(keeperSave(b));
  if (b.k !== key()) return json({ ok: false, error: 'This connection code is wrong. Copy it again from the Sheet.' });
  if (b.api === 'kset') return json(keeperSet(b));
  if (b.api === 'kget') return json(keeperGet(b));
  if (b.api === 'replies') { var d = String(b.d || ''); var t = tally(d), rs = replies(d), mk = marks(d), byName = {}, raw = {}; activePlayers(d).forEach(function (p) { raw[p.name] = rs[p.token] || ''; byName[p.name] = mk.out[p.name] ? 'out' : (rs[p.token] || (mk.yes[p.name] ? 'told' : '')); }); return json({ ok: true, date: d, replies: byName, raw: raw, counts: { in: t.yes.length, out: t.no.length + t.marked.length, none: t.none.length, subs: t.subs.length } }); }
  if (b.api === 'day' || b.api === 'approve') {
    var dd = String(b.d || '');
    if (!dayState(dd)) return json({ ok: false, error: 'That game day is not on the list. Tap Update sheet first.' });
    if (b.api === 'approve') {
      if (['all', 'invite', 'skip'].indexOf(b.scope) < 0) return json({ ok: false, error: 'Unknown choice' });
      var cur = dayState(dd); if (cur.invite && !(b.scope === 'all' && cur.approved === 'invite')) return json({ ok: false, error: 'The invite already went out for that day.' });
      approve(key(), dd, String(b.scope));
    }
    var st = dayState(dd), at = function (v) { return !v ? '' : v instanceof Date ? Utilities.formatDate(v, TZ, "EEE h:mm a") : String(v).replace(/^'/, ''); };
    return json({ ok: true, date: dd, approved: st.approved, asked: !!st.asked, invite: at(st.invite), rem1: at(st.rem1), rem2: at(st.rem2), summary: at(st.summary), follow: at(st.follow), testMode: testMode(),
      plan: { first: slotText(dd, schedule().invite), firstDue: dueAt(dd, schedule().invite) <= nowNY().stamp, after: followUps(dd).map(function (x) { return x.text; }) },
      hours: { invite: hourText(setting('Invite at (hour)')), rem1: hourText(setting('First reminder at (hour)')), rem2: hourText(setting('Second reminder and summary at (hour)')) } });
  }
  if (b.api !== 'sync') return json({ ok: false, error: 'Unknown request' });
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    var sh = sheet('Players'), cur = players(), used = {}, tok = parseOr(PropertiesService.getScriptProperties().getProperty('TOKENS'), {});
    var lk = function (x) { return String(x || '').trim().toLowerCase(); }, rows0 = [];
    var list = (b.players || []).filter(function (p) { return p && p.name; }).slice(0, 60);
    /* same name and email first, then same name, then same email; one old link is never given to two people */
    var want = [function (p, o) { return lk(o.name) === lk(p.name) && lk(o.email) === lk(p.email); }, function (p, o) { return lk(o.name) === lk(p.name); }, function (p, o) { return lk(p.email) && lk(o.email) === lk(p.email); }];
    want.forEach(function (same) { list.forEach(function (p, i) { if (rows0[i]) return; for (var c = 0; c < cur.length; c++) if (cur[c].token && !used[cur[c].token] && same(p, cur[c])) { rows0[i] = cur[c].token; used[cur[c].token] = 1; return; } }); });
    cur.forEach(function (o) { if (o.token) tok[lk(o.name) + '|' + lk(o.email)] = o.token; });
    list.forEach(function (p, i) { var t = tok[lk(p.name) + '|' + lk(p.email)]; if (!rows0[i] && t && !used[t]) { rows0[i] = t; used[t] = 1; } });
    var tk = Object.keys(tok); tk.slice(0, Math.max(0, tk.length - 80)).forEach(function (x) { delete tok[x]; });
    try { PropertiesService.getScriptProperties().setProperty('TOKENS', JSON.stringify(tok)); } catch (x) {}
    var rows = list.map(function (p, i) {
      var em = String(p.email || '').trim();
      var days = (p.days || []).filter(function (d) { return /^\d{4}-\d{2}-\d{2}$/.test(d); }).join(', ');
      return [String(p.name).trim(), em, rows0[i] || Utilities.getUuid().replace(/-/g, '').slice(0, 16), 'TRUE', days ? "'" + days : ''];
    });
    sh.getRange(1, 5).setValue('Game days');
    if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, 5).clearContent();
    if (rows.length) sh.getRange(2, 1, rows.length, 5).setValues(rows);
    var ds = sheet('Days'), have = gameDates();
    (b.dates || []).filter(function (d) { return /^\d{4}-\d{2}-\d{2}$/.test(d) && have.indexOf(d) < 0; }).forEach(function (d) { ds.appendRow(["'" + d, '', '', '', '', '', '']); });
    /* days that were skipped or changed in the app come off the list, unless their first email already went out */
    if ((b.dates || []).length) { var dv = ds.getDataRange().getValues(), td = nowNY().date; for (var q = dv.length - 1; q >= 1; q--) { var dq = cellISO(dv[q][0]); if (dq > td && b.dates.indexOf(dq) < 0 && !dv[q][3]) ds.deleteRow(q + 1); } }
    if (b.avail && typeof b.avail === 'object') {
      var ms = sheet('Marked') || (function () { var x = SpreadsheetApp.getActive().insertSheet('Marked'); x.appendRow(TABS.Marked[0]); return x; })();
      var keep = ms.getDataRange().getValues().slice(1).filter(function (r) { return r[0] !== '' && !(cellISO(r[0]) in b.avail); });
      var add = [];
      Object.keys(b.avail).forEach(function (d) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return; var a = b.avail[d] || {};
        (a.out || []).slice(0, 60).forEach(function (n) { add.push(["'" + d, String(n), 'out', '']); });
        (a.subs || []).slice(0, 60).forEach(function (x) { add.push(["'" + d, String(x.name || ''), 'sub', String(x.forName || '')]); });
        (a.in || []).slice(0, 60).forEach(function (n) { add.push(["'" + d, String(n), 'in', '']); });
      });
      var all = keep.map(function (r) { return ["'" + cellISO(r[0]), r[1], r[2], r[3]]; }).concat(add);
      if (ms.getLastRow() > 1) ms.getRange(2, 1, ms.getLastRow() - 1, 4).clearContent();
      if (all.length) ms.getRange(2, 1, all.length, 4).setValues(all);
    }
    if (b.url && URL_RE.test(String(b.url))) { setSetting('Web app URL', String(b.url)); refreshConnectionCode(); }
    if (b.courts) setSetting('Courts', +b.courts);
    if (b.mail && b.mail.v === 2) {
      var hr = function (x, z) { x = Math.round(+x); return x >= 5 && x <= 21 ? x : z; }, dy = function (x, z) { x = Math.round(+x); return x >= 1 && x <= 6 ? x : z; }, on = function (x) { return x && x.on ? 'TRUE' : 'FALSE'; };
      var mi = b.mail.first || {}, mf = b.mail.follow || {}, m1 = b.mail.rem1 || {}, m2 = b.mail.rem2 || {};
      setSetting('Send invites', on(mi)); setSetting('First email: days before', dy(mi.days, 1)); setSetting('Invite at (hour)', hr(mi.hour, 10));
      setSetting('Ask me to approve at (hour)', Math.max(6, hr(mi.hour, 10) - 2));
      setSetting('Send follow-up', on(mf)); setSetting('Follow-up: days before', dy(mf.days, 1)); setSetting('Follow-up at (hour)', hr(mf.hour, 10));
      setSetting('Send reminders', 'TRUE');
      setSetting('Send first reminder', on(m1)); setSetting('First reminder: days before', dy(m1.days, 1)); setSetting('First reminder at (hour)', hr(m1.hour, 15));
      setSetting('Send last reminder', on(m2)); setSetting('Last reminder: days before', dy(m2.days, 1)); setSetting('Second reminder and summary at (hour)', hr(m2.hour, 18));
    } else if (b.mail && typeof b.mail === 'object') { setSetting('Send invites', b.mail.inv ? 'TRUE' : 'FALSE'); setSetting('Send reminders', b.mail.rem ? 'TRUE' : 'FALSE'); }
    if (b.startTime) setSetting('Start time', "'" + String(b.startTime));
    var noEmail = rows.filter(function (r) { return !r[1]; }).map(function (r) { return r[0]; });
    return json({ ok: true, players: rows.length, noEmail: noEmail, dates: gameDates().length, testMode: testMode(), plan: 2 });
  } finally { lock.releaseLock(); }
}

/* ---------- Yasser's pages (opened from his emails) ---------- */
function page(inner) {
  return HtmlService.createHtmlOutput('<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>' +
    'body{font-family:Arial,Helvetica,sans-serif;background:#EEF0F4;color:#1C2440;margin:0;padding:16px}main{max-width:560px;margin:0 auto;display:flex;flex-direction:column;gap:14px}' +
    '.card{background:#fff;border-radius:18px;padding:16px;box-shadow:0 2px 0 #D4D8E0,0 12px 20px -12px rgba(28,40,80,.35)}h1{font-size:22px;margin:0}h2{font-size:17px;margin:0 0 6px}' +
    'button{font:inherit;font-weight:bold;border:0;border-radius:999px;padding:14px 18px;min-height:48px;cursor:pointer;width:100%}.pri{background:#22408E;color:#fff}.sec{background:#EEF1F6;color:#22408E}.warn{background:#FFF4D6;padding:10px 12px;border-radius:12px}' +
    '.row{display:flex;justify-content:space-between;gap:8px;padding:6px 0;border-top:1px solid #EEF1F6}.row:first-child{border-top:0}.btns{display:flex;flex-direction:column;gap:8px}#msg{font-weight:bold;color:#1C5A40}a{color:#22408E}' +
    '</style></head><body><main id="main">' + inner + '</main><script>var K=' + JSON.stringify(key()) + ';function go(d,s){document.getElementById("msg").textContent="Saving…";google.script.run.withSuccessHandler(function(h){document.getElementById("main").innerHTML=h;}).withFailureHandler(function(e){document.getElementById("msg").textContent=e.message;}).approve(K,d,s);}' +
    'function test(){document.getElementById("msg").textContent="Sending…";google.script.run.withSuccessHandler(function(t){document.getElementById("msg").textContent=t;}).withFailureHandler(function(e){document.getElementById("msg").textContent=e.message;}).sendTestNow(K);}</script></body></html>')
    .setTitle(String(setting('Event name')) + ' replies').addMetaTag('viewport', 'width=device-width, initial-scale=1');
}
function dayView(d) {
  var s = dayState(d), ev = String(setting('Event name')); if (!s) return '<div class="card"><p>That game day is not on the list.</p></div>';
  var t = tally(d), status = s.approved === 'all' ? 'Approved: first email and reminders' : s.approved === 'invite' ? 'Approved: first email only' : s.approved === 'skip' ? 'Skipped: no emails this week' : 'Not approved yet. Nothing has been sent.';
  var at = function (v) { return v instanceof Date ? Utilities.formatDate(v, TZ, "EEE MMM d 'at' h:mm a") : String(v).replace(/^'/, ''); };
  var sent = [s.invite ? 'Invite sent ' + at(s.invite) : '', s.follow ? 'Follow-up sent ' + at(s.follow) : '', s.rem1 ? 'Reminder 1 sent ' + at(s.rem1) : '', s.rem2 ? 'Reminder 2 sent ' + at(s.rem2) : ''].filter(Boolean).join('<br>');
  if (s.invite && s.approved === 'invite') sent += '<br>The buttons go away once the invite is out.';
  var btns = (!s.invite && s.approved !== 'skip') ? '<div class="btns"><button class="pri" onclick="go(\'' + d + '\',\'all\')">Approve: first email ' + esc(dueAt(d, schedule().invite) > nowNY().stamp ? slotText(d, schedule().invite) : 'now') + (followUps(d).length ? ', then ' + esc(andList(followUps(d).map(function (x) { return x.text; }))) : '') + '</button>' +
    '<button class="sec" onclick="go(\'' + d + '\',\'invite\')">First email only, no reminders</button><button class="sec" onclick="go(\'' + d + '\',\'skip\')">Skip this week (send nothing)</button></div>' : '';
  return '<div class="card"><h1>' + esc(ev) + '</h1><p>' + esc(niceDate(d)) + ' · ' + esc(startTime()) + '</p>' +
    (testMode() ? '<p class="warn">Test mode is on: all emails go to you, not the players.</p>' : '') + '<p><b>' + status + '</b></p>' + (sent ? '<p style="font-size:14px;color:#5C6378">' + sent + '</p>' : '') + btns + '<p id="msg"></p></div>' +
    '<div class="card"><h2>Replies</h2>' + summaryHTML(d) + '</div>';
}
function homeView() {
  var today = nowNY().date, ds = gameDates().filter(function (d) { return d >= today; }).sort().slice(0, 8);
  var rows = ds.map(function (d) { var s = dayState(d), t = tally(d); return '<div class="row"><a href="' + esc(adminLink('day', d)) + '" target="_top">' + esc(niceDate(d, 'short')) + '</a><span>' + (s.approved || 'not approved') + ' · ' + t.yes.length + ' in, ' + t.no.length + ' out</span></div>'; }).join('');
  return '<div class="card"><h1>' + esc(setting('Event name')) + '</h1>' + (testMode() ? '<p class="warn">Test mode is on: all emails go to you, not the players.</p>' : '') +
    '<p>' + activePlayers().length + ' players with email · ' + gameDates().length + ' game days</p></div>' +
    '<div class="card"><h2>Coming up</h2>' + (rows || '<p>No game days yet. Send them from the app.</p>') + '</div>' +
    '<div class="card"><h2>Try it</h2><p>Sends you every email for the next game day. Nobody else gets anything.</p><button class="pri" onclick="test()">Send me a test now</button><p id="msg"></p></div>';
}

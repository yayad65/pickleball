// Tests for firestore.rules, run against the Firestore emulator: `npm test` in this folder.
// Each test signs in as a pretend person and checks Google allows or refuses one read or write.
//
// The pretend league has two sessions, s1 and s2, and one person per role:
//   owner@     owner (new-style record)         legacy@   owner (first-owner record: { role: 'owner' })
//   ed1@       editor of s1                     ed2@      editor of s2
//   spec1@     spectator of s1                  both@     editor of s1 AND spectator of s2
//   pat@       regular player in s1 (has a page, regular: true, played 2026-12-02)
//   sam@       substitute in s1 on 2026-12-02 only (page with regular: false)
//   oldview@   an old-style { role: 'viewer' } record, odd@ an unknown role: both get nothing
import { test, before, after, beforeEach } from 'node:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';

// RULES_FILE lets a mutation check load a deliberately broken copy (the tests must then fail).
const RULES = readFileSync(process.env.RULES_FILE || new URL('../firestore.rules', import.meta.url), 'utf8');
let env;

// A Google sign-in as `email`; Google accounts always arrive with email_verified = true.
const as = (email, verified = true) => env.authenticatedContext(email, { email, email_verified: verified }).firestore();
const anon = () => env.unauthenticatedContext().firestore();
const DAY = (date, seasonId) => ({ date, seasonId, players: ['p1', 'p2', 'p3', 'p4'], out: [], rounds: [{ games: [{ a: ['p1', 'p2'], b: ['p3', 'p4'], sa: 11, sb: 7 }], sits: [], done: true }] });
const VIEW = (seasonId, email, regular, days) => ({ seasonId, email, regular, days, name: 'X', games: [] });
const by = (who, x) => ({ ...x, addedBy: who });

before(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-pickleball', firestore: { rules: RULES, host: '127.0.0.1', port: 8080 } });
});
after(async () => {
  // Save the emulator's rule-coverage report (what each expression evaluated to) for inspection.
  try {
    const r = await fetch('http://127.0.0.1:8080/emulator/v1/projects/demo-pickleball:ruleCoverage');
    if (r.ok) writeFileSync(new URL('./.tmp/rule-coverage.json', import.meta.url), await r.text());
  } catch (e) {}
  await env.cleanup();
});
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (c) => {
    const db = c.firestore();
    const put = (p, d) => db.doc(p).set(d);
    await put('access/owner@example.com', { owner: true, addedBy: 'console' });
    await put('access/legacy@example.com', { role: 'owner' });
    await put('access/ed1@example.com', { editor: ['s1'], addedBy: 'owner@example.com' });
    await put('access/ed2@example.com', { editor: ['s2'], addedBy: 'owner@example.com' });
    await put('access/spec1@example.com', { spectator: ['s1'], addedBy: 'owner@example.com' });
    await put('access/both@example.com', { editor: ['s1'], spectator: ['s2'], addedBy: 'owner@example.com' });
    await put('access/oldview@example.com', { role: 'viewer' });
    await put('access/odd@example.com', { role: 'admin' });
    await put('league/settings', { courts: 2 });
    await put('league/private', { invite: { code: 'secret' } });
    await put('league/unassigned', { people: {} });
    await put('league/config', { courts: 2, roster: {} });
    await put('seasons/s1', { def: { id: 's1', name: 'Fall' }, people: {} });
    await put('seasons/s2', { def: { id: 's2', name: 'Winter' }, people: {} });
    await put('seasonEmails/s1', { emails: {} });
    await put('seasonEmails/s2', { emails: {} });
    await put('sessions/2026-12-02', DAY('2026-12-02', 's1'));
    await put('sessions/2027-01-06', DAY('2027-01-06', 's2'));
    await put('playerViews/s1~pat@example.com', VIEW('s1', 'pat@example.com', true, ['2026-12-02']));
    await put('playerViews/s1~sam@example.com', VIEW('s1', 'sam@example.com', false, ['2026-12-02']));
    await put('rankings/s1', { seasonId: 's1', regulars: [] });
    await put('rankings/s2', { seasonId: 's2', regulars: [] });
    await put('dayRankings/2026-12-02', { seasonId: 's1', rows: [] });
    await put('dayRankings/2026-12-09', { seasonId: 's1', rows: [] });
  });
});

// ---------- nobody / strangers ----------
test('nobody signed in: cannot read or write anything', async () => {
  const db = anon();
  await assertFails(db.doc('league/settings').get());
  await assertFails(db.doc('sessions/2026-12-02').get());
  await assertFails(db.doc('rankings/s1').get());
  await assertFails(db.doc('league/settings').set({ courts: 3 }));
});

test('signed in but on no list and no roster: cannot read or write anything', async () => {
  const db = as('stranger@example.com');
  await assertFails(db.doc('league/settings').get());
  await assertFails(db.doc('seasons/s1').get());
  await assertFails(db.collection('sessions').get());
  await assertFails(db.collection('sessions').where('seasonId', '==', 's1').get());
  await assertFails(db.doc('rankings/s1').get());
  await assertFails(db.doc('dayRankings/2026-12-02').get());
  await assertFails(db.doc('playerViews/s1~pat@example.com').get());
  await assertFails(db.doc('sessions/2026-12-09').set(DAY('2026-12-09', 's1')));
});

test('a stranger may read their own (missing) access record and look for their own pages', async () => {
  const db = as('stranger@example.com');
  const snap = await assertSucceeds(db.doc('access/stranger@example.com').get());
  if (snap.exists) throw new Error('expected no record');
  const q = await assertSucceeds(db.collection('playerViews').where('email', '==', 'stranger@example.com').get());
  if (!q.empty) throw new Error('expected no pages');
});

test('old-style viewer/editor records and unknown roles get nothing', async () => {
  for (const who of ['oldview@example.com', 'odd@example.com']) {
    await assertFails(as(who).doc('league/settings').get());
    await assertFails(as(who).doc('seasons/s1').get());
  }
});

test('an unverified email gets nothing, even an owner', async () => {
  await assertFails(as('owner@example.com', false).doc('league/settings').get());
});

// ---------- owners ----------
test('owner: reads and changes everything, in every session', async () => {
  const db = as('owner@example.com');
  for (const p of ['league/settings', 'league/private', 'league/unassigned', 'league/config', 'seasons/s2', 'seasonEmails/s2',
    'sessions/2027-01-06', 'playerViews/s1~pat@example.com', 'rankings/s2', 'dayRankings/2026-12-09']) await assertSucceeds(db.doc(p).get());
  await assertSucceeds(db.collection('sessions').get());
  await assertSucceeds(db.collection('seasons').get());
  await assertSucceeds(db.collection('seasonEmails').get());
  await assertSucceeds(db.doc('league/private').set({ invite: { code: 'new' } }));
  await assertSucceeds(db.doc('sessions/2027-01-13').set(DAY('2027-01-13', 's2')));
  await assertSucceeds(db.doc('seasons/s3').set({ def: { id: 's3', name: 'Spring' } }));
  await assertSucceeds(db.doc('seasons/s2').delete());
});

test('the old all-in-one league/config is a read-only backup, even for owners', async () => {
  const db = as('owner@example.com');
  await assertSucceeds(db.doc('league/config').get());
  await assertFails(db.doc('league/config').set({ courts: 3, roster: {} }));
  await assertFails(as('ed1@example.com').doc('league/config').get());
});

test('the first owners added in the console ({ role: "owner" }) count as owners', async () => {
  const db = as('legacy@example.com');
  await assertSucceeds(db.doc('league/private').get());
  await assertSucceeds(db.collection('access').get());
  await assertSucceeds(db.doc('access/ann@example.com').set(by('legacy@example.com', { spectator: ['s1'] })));
});

// ---------- the access list ----------
test('only owners see and change the access list', async () => {
  await assertSucceeds(as('owner@example.com').collection('access').get());
  for (const who of ['ed1@example.com', 'spec1@example.com', 'pat@example.com']) {
    await assertFails(as(who).collection('access').get());
    await assertFails(as(who).doc('access/friend@example.com').set(by(who, { editor: ['s1'] })));
    await assertFails(as(who).doc('access/' + who).set(by(who, { owner: true })));
  }
  await assertFails(as('ed1@example.com').doc('access/spec1@example.com').delete());
});

test('owner: can grant owner, editor and spectator roles per session, change and remove them', async () => {
  const db = as('owner@example.com');
  await assertSucceeds(db.doc('access/ann@example.com').set(by('owner@example.com', { spectator: ['s1', 's2'] })));
  await assertSucceeds(db.doc('access/bob@example.com').set(by('owner@example.com', { editor: ['s2'], spectator: ['s1'] })));
  await assertSucceeds(db.doc('access/cara@example.com').set(by('owner@example.com', { owner: true })));
  await assertSucceeds(db.doc('access/oldview@example.com').set(by('owner@example.com', { spectator: ['s1'] }))); // converts an old record
  await assertSucceeds(db.doc('access/ed1@example.com').delete());
});

test('owner: cannot change or remove their own record, so the league never runs out of owners', async () => {
  const db = as('owner@example.com');
  await assertFails(db.doc('access/owner@example.com').set(by('owner@example.com', { owner: false })));
  await assertFails(db.doc('access/owner@example.com').delete());
  await assertFails(as('Owner@Example.com').doc('access/owner@example.com').delete()); // case can't sneak past
});

test('owner: access records must be well formed', async () => {
  const db = as('owner@example.com');
  const ok = { editor: ['s1'] };
  await assertFails(db.doc('access/Ann@Example.com').set(by('owner@example.com', ok))); // not lower case
  await assertFails(db.doc('access/not-an-email').set(by('owner@example.com', ok)));
  await assertFails(db.doc('access/a~b@example.com').set(by('owner@example.com', ok))); // ~ would break page names
  await assertFails(db.doc('access/ann@example.com').set(ok)); // no addedBy
  await assertFails(db.doc('access/ann@example.com').set(by('someone@example.com', ok))); // wrong addedBy
  await assertFails(db.doc('access/ann@example.com').set(by('owner@example.com', { role: 'owner' }))); // old shape
  await assertFails(db.doc('access/ann@example.com').set(by('owner@example.com', { owner: 'yes' }))); // not true/false
  await assertFails(db.doc('access/ann@example.com').set(by('owner@example.com', { editor: 's1' }))); // not a list
  await assertFails(db.doc('access/ann@example.com').set(by('owner@example.com', { ...ok, note: 'x' }))); // extra field
});

test('a removed editor loses access at once', async () => {
  await assertSucceeds(as('owner@example.com').doc('access/ed1@example.com').delete());
  await assertFails(as('ed1@example.com').doc('seasons/s1').get());
  await assertFails(as('ed1@example.com').doc('sessions/2026-12-09').set(DAY('2026-12-09', 's1')));
});

// ---------- editors (per session) ----------
test('editor: sees only their session', async () => {
  const db = as('ed1@example.com');
  await assertSucceeds(db.doc('league/settings').get());
  await assertSucceeds(db.doc('seasons/s1').get());
  await assertSucceeds(db.doc('seasonEmails/s1').get());
  await assertSucceeds(db.doc('sessions/2026-12-02').get());
  await assertSucceeds(db.collection('sessions').where('seasonId', '==', 's1').get());
  await assertSucceeds(db.doc('rankings/s1').get());
  await assertSucceeds(db.doc('dayRankings/2026-12-02').get());
  await assertSucceeds(db.collection('playerViews').where('seasonId', '==', 's1').get());
  await assertSucceeds(db.collection('dayRankings').where('seasonId', '==', 's1').get());
  // not the other session, not league-wide lists, not owner-only records
  await assertFails(db.doc('seasons/s2').get());
  await assertFails(db.doc('seasonEmails/s2').get());
  await assertFails(db.doc('sessions/2027-01-06').get());
  await assertFails(db.collection('sessions').get());
  await assertFails(db.collection('sessions').where('seasonId', '==', 's2').get());
  await assertFails(db.collection('seasons').get());
  await assertFails(db.collection('playerViews').where('seasonId', '==', 's2').get());
  await assertFails(db.doc('rankings/s2').get());
  for (const p of ['league/private', 'league/unassigned', 'league/config']) await assertFails(db.doc(p).get());
});

test('editor: runs their session (game days, session record, emails, player pages, rankings)', async () => {
  const db = as('ed1@example.com');
  await assertSucceeds(db.doc('sessions/2026-12-09').set(DAY('2026-12-09', 's1')));
  await assertSucceeds(db.doc('sessions/2026-12-02').delete());
  await assertSucceeds(db.doc('seasons/s1').set({ def: { id: 's1', name: 'Fall' }, people: { p9: { name: 'New Sub' } } }));
  await assertSucceeds(db.doc('seasonEmails/s1').set({ emails: { p9: 'new@example.com' } }));
  await assertSucceeds(db.doc('league/settings').set({ courts: 3 }));
  await assertSucceeds(db.doc('playerViews/s1~new@example.com').set(VIEW('s1', 'new@example.com', false, ['2026-12-09'])));
  await assertSucceeds(db.doc('playerViews/s1~pat@example.com').delete());
  await assertSucceeds(db.doc('rankings/s1').set({ seasonId: 's1', regulars: [] }));
  await assertSucceeds(db.doc('dayRankings/2026-12-09').set({ seasonId: 's1', rows: [] }));
});

test('editor: cannot touch other sessions or owner-only things', async () => {
  const db = as('ed1@example.com');
  await assertFails(db.doc('sessions/2027-01-13').set(DAY('2027-01-13', 's2')));
  await assertFails(db.doc('sessions/2026-12-02').set(DAY('2026-12-02', 's2'))); // move a day into s2
  await assertFails(db.doc('sessions/2027-01-06').set(DAY('2027-01-06', 's1'))); // pull a day out of s2
  await assertFails(db.doc('sessions/2027-01-06').delete());
  await assertFails(db.doc('seasons/s2').set({ def: { id: 's2' } }));
  await assertFails(db.doc('seasons/s1').set({ def: { id: 's2' } })); // record and its id must agree
  await assertFails(db.doc('seasons/s1').delete()); // only owners delete sessions
  await assertFails(db.doc('seasons/s9').set({ def: { id: 's9' } })); // only owners create sessions
  await assertFails(db.doc('league/private').set({ invite: { code: 'x' } }));
  await assertFails(db.doc('playerViews/s2~pat@example.com').set(VIEW('s2', 'pat@example.com', true, [])));
  await assertFails(db.doc('playerViews/s1~pat@example.com').set(VIEW('s1', 'sam@example.com', true, []))); // name must match
  await assertFails(db.doc('rankings/s2').set({ seasonId: 's2', regulars: [] }));
  await assertFails(db.doc('rankings/s1').set({ seasonId: 's2', regulars: [] }));
  await assertFails(db.doc('dayRankings/2027-01-06').set({ seasonId: 's2', rows: [] }));
  await assertFails(db.doc('dayRankings/2026-12-02').set({ seasonId: 's2', rows: [] })); // move a day's ranking into s2
  await assertFails(db.doc('sessions/hello').set(DAY('hello', 's1'))); // game days are named by date
});

// ---------- spectators (per session) ----------
test('spectator: sees their whole session, read-only, and nothing else', async () => {
  const db = as('spec1@example.com');
  await assertSucceeds(db.doc('league/settings').get());
  await assertSucceeds(db.doc('seasons/s1').get());
  await assertSucceeds(db.collection('sessions').where('seasonId', '==', 's1').get());
  await assertSucceeds(db.doc('rankings/s1').get());
  await assertSucceeds(db.doc('dayRankings/2026-12-09').get());
  await assertFails(db.doc('seasonEmails/s1').get()); // no emails
  await assertFails(db.doc('seasons/s2').get());
  await assertFails(db.collection('sessions').where('seasonId', '==', 's2').get());
  await assertFails(db.collection('playerViews').where('seasonId', '==', 's1').get()); // not players' private pages
  await assertFails(db.doc('league/settings').set({ courts: 3 }));
  await assertFails(db.doc('sessions/2026-12-02').set(DAY('2026-12-02', 's1')));
  await assertFails(db.doc('seasons/s1').set({ def: { id: 's1' } }));
  await assertFails(db.doc('rankings/s1').set({ seasonId: 's1', regulars: [] }));
});

test('several roles add up: editor of s1 and spectator of s2', async () => {
  const db = as('both@example.com');
  await assertSucceeds(db.doc('sessions/2026-12-09').set(DAY('2026-12-09', 's1')));
  await assertSucceeds(db.collection('sessions').where('seasonId', '==', 's2').get());
  await assertSucceeds(db.doc('seasons/s2').get());
  await assertFails(db.doc('sessions/2027-01-13').set(DAY('2027-01-13', 's2')));
  await assertFails(db.doc('seasonEmails/s2').get());
});

// ---------- players and substitutes (automatic, from the roster) ----------
test('player: sees only their own page, their session ranking and the days they played', async () => {
  const db = as('pat@example.com');
  await assertSucceeds(db.doc('playerViews/s1~pat@example.com').get());
  await assertSucceeds(db.collection('playerViews').where('email', '==', 'pat@example.com').get());
  await assertSucceeds(db.doc('rankings/s1').get());
  await assertSucceeds(db.doc('dayRankings/2026-12-02').get());
  await assertFails(db.doc('playerViews/s1~sam@example.com').get()); // someone else's page
  await assertFails(db.collection('playerViews').where('seasonId', '==', 's1').get());
  await assertFails(db.doc('dayRankings/2026-12-09').get()); // a day they didn't play
  await assertFails(db.doc('rankings/s2').get());
  await assertFails(db.doc('seasons/s1').get());
  await assertFails(db.doc('sessions/2026-12-02').get());
  await assertFails(db.collection('sessions').where('seasonId', '==', 's1').get());
  await assertFails(db.doc('league/settings').get());
  await assertFails(db.doc('playerViews/s1~pat@example.com').set(VIEW('s1', 'pat@example.com', true, ['2026-12-09'])));
});

test('substitute: sees their own page and that day\'s ranking, not the session ranking', async () => {
  const db = as('sam@example.com');
  await assertSucceeds(db.doc('playerViews/s1~sam@example.com').get());
  await assertSucceeds(db.doc('dayRankings/2026-12-02').get());
  await assertFails(db.doc('rankings/s1').get());
  await assertFails(db.doc('dayRankings/2026-12-09').get());
  await assertFails(db.doc('playerViews/s1~pat@example.com').get());
});

test('email case does not matter (Pat@Example.com is pat@example.com)', async () => {
  await assertSucceeds(as('Pat@Example.com').doc('playerViews/s1~pat@example.com').get());
  await assertSucceeds(as('ED1@example.com').doc('seasons/s1').get());
});

test('a game day stored as JSON text (list-inside-list fallback) still carries its session', async () => {
  const db = as('ed1@example.com');
  await assertSucceeds(db.doc('sessions/2026-12-16').set({ __json: JSON.stringify({ rounds: [[1, 2]] }), seasonId: 's1' }));
  await assertFails(db.doc('sessions/2026-12-23').set({ __json: JSON.stringify({ rounds: [[1, 2]] }) })); // no session: owners only
});

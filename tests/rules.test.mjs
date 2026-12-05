// Tests for firestore.rules, run against the Firestore emulator: `npm test` in this folder.
// Each test signs in as a pretend person and checks Google allows or refuses one read or write.
import { test, before, after, beforeEach } from 'node:test';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';

const RULES = readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8');
let env;

// A Google sign-in as `email`; Google accounts always arrive with email_verified = true.
const as = (email, verified = true) => env.authenticatedContext(email, { email, email_verified: verified }).firestore();
const anon = () => env.unauthenticatedContext().firestore();
const SESSION = { date: '2026-12-09', seasonId: 's1', players: [1, 2, 3, 4], out: [], rounds: [{ games: [{ a: [1, 2], b: [3, 4], sa: 11, sb: 7 }], sits: [], done: true }] };

before(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-pickleball', firestore: { rules: RULES, host: '127.0.0.1', port: 8080 } });
});
after(async () => {
  // Save the emulator's rule-coverage report (what each expression evaluated to) for inspection.
  try {
    const r = await fetch('http://127.0.0.1:8080/emulator/v1/projects/demo-pickleball:ruleCoverage');
    if (r.ok) (await import('node:fs')).writeFileSync(new URL('./.tmp/rule-coverage.json', import.meta.url), await r.text());
  } catch (e) {}
  await env.cleanup();
});
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (c) => {
    const db = c.firestore();
    await db.doc('access/owner@example.com').set({ role: 'owner' });
    await db.doc('access/owner2@example.com').set({ role: 'owner' });
    await db.doc('access/dad@example.com').set({ role: 'editor' });
    await db.doc('access/viewer@example.com').set({ role: 'viewer' });
    await db.doc('access/odd@example.com').set({ role: 'admin' }); // not a real role
    await db.doc('league/config').set({ courts: 2, roster: {} });
    await db.doc('sessions/2026-12-02').set(SESSION);
  });
});

test('nobody signed in: cannot read or write anything', async () => {
  await assertFails(anon().doc('league/config').get());
  await assertFails(anon().doc('sessions/2026-12-02').get());
  await assertFails(anon().doc('league/config').set({ courts: 3 }));
});

test('signed in but not on the list: cannot read or write', async () => {
  const db = as('stranger@example.com');
  await assertFails(db.doc('league/config').get());
  await assertFails(db.collection('sessions').get());
  await assertFails(db.doc('sessions/2026-12-09').set(SESSION));
});

test('a stranger may read their own (missing) access record, which is how the app shows "not on the list"', async () => {
  const snap = await assertSucceeds(as('stranger@example.com').doc('access/stranger@example.com').get());
  if (snap.exists) throw new Error('expected no record');
});

test('nobody can read someone else\'s access record', async () => {
  await assertFails(as('viewer@example.com').doc('access/dad@example.com').get());
  await assertFails(as('dad@example.com').doc('access/viewer@example.com').get());
});

test('only owners can change the access list: editors, viewers and strangers cannot', async () => {
  await assertFails(as('dad@example.com').doc('access/friend@example.com').set({ role: 'editor', addedBy: 'dad@example.com' }));
  await assertFails(as('dad@example.com').doc('access/viewer@example.com').delete());
  await assertFails(as('viewer@example.com').doc('access/viewer@example.com').set({ role: 'editor', addedBy: 'viewer@example.com' }));
  await assertFails(as('stranger@example.com').doc('access/stranger@example.com').set({ role: 'viewer', addedBy: 'stranger@example.com' }));
});

test('only owners can see the whole access list', async () => {
  await assertSucceeds(as('owner@example.com').collection('access').get());
  await assertSucceeds(as('owner@example.com').doc('access/viewer@example.com').get());
  await assertFails(as('dad@example.com').collection('access').get());
  await assertFails(as('viewer@example.com').collection('access').get());
});

test('owner: can add viewers, editors and owners, change roles, and remove people', async () => {
  const db = as('owner@example.com');
  await assertSucceeds(db.doc('access/ann@example.com').set({ role: 'viewer', addedBy: 'owner@example.com' }));
  await assertSucceeds(db.doc('access/bob@example.com').set({ role: 'editor', addedBy: 'owner@example.com' }));
  await assertSucceeds(db.doc('access/cara@example.com').set({ role: 'owner', addedBy: 'owner@example.com' }));
  await assertSucceeds(db.doc('access/viewer@example.com').set({ role: 'editor', addedBy: 'owner@example.com' }));
  await assertSucceeds(db.doc('access/owner2@example.com').set({ role: 'editor', addedBy: 'owner@example.com' }));
  await assertSucceeds(db.doc('access/dad@example.com').delete());
});

test('owner: can read and change the league like an editor', async () => {
  const db = as('owner@example.com');
  await assertSucceeds(db.doc('league/config').get());
  await assertSucceeds(db.doc('league/config').set({ courts: 3 }));
  await assertSucceeds(db.doc('sessions/2026-12-09').set(SESSION));
});

test('owner: cannot change or remove their own record, so the league never runs out of owners', async () => {
  const db = as('owner@example.com');
  await assertFails(db.doc('access/owner@example.com').set({ role: 'viewer', addedBy: 'owner@example.com' }));
  await assertFails(db.doc('access/owner@example.com').delete());
  await assertFails(as('Owner@Example.com').doc('access/owner@example.com').delete()); // case can't sneak past
});

test('owner: access records must be well formed', async () => {
  const db = as('owner@example.com');
  await assertFails(db.doc('access/Ann@Example.com').set({ role: 'viewer', addedBy: 'owner@example.com' })); // not lower case
  await assertFails(db.doc('access/not-an-email').set({ role: 'viewer', addedBy: 'owner@example.com' }));
  await assertFails(db.doc('access/ann@example.com').set({ role: 'admin', addedBy: 'owner@example.com' })); // unknown role
  await assertFails(db.doc('access/ann@example.com').set({ role: 'viewer' })); // no addedBy
  await assertFails(db.doc('access/ann@example.com').set({ role: 'viewer', addedBy: 'someone@example.com' })); // wrong addedBy
  await assertFails(db.doc('access/ann@example.com').set({ role: 'viewer', addedBy: 'owner@example.com', note: 'x' })); // extra field
});

test('a removed owner loses access at once', async () => {
  await assertSucceeds(as('owner@example.com').doc('access/owner2@example.com').delete());
  await assertFails(as('owner2@example.com').doc('league/config').get());
  await assertFails(as('owner2@example.com').doc('access/owner@example.com').delete());
});

test('viewer: can read the league, cannot change it', async () => {
  const db = as('viewer@example.com');
  await assertSucceeds(db.doc('league/config').get());
  await assertSucceeds(db.collection('sessions').get());
  await assertFails(db.doc('league/config').set({ courts: 3 }));
  await assertFails(db.doc('sessions/2026-12-09').set(SESSION));
  await assertFails(db.doc('sessions/2026-12-02').delete());
});

test('editor: can read and change the league', async () => {
  const db = as('dad@example.com');
  await assertSucceeds(db.doc('league/config').get());
  await assertSucceeds(db.collection('sessions').get());
  await assertSucceeds(db.doc('league/config').set({ courts: 3, roster: { 1: { name: 'Ann' } } }));
  await assertSucceeds(db.doc('sessions/2026-12-09').set(SESSION));
  await assertSucceeds(db.doc('sessions/2026-12-02').delete());
});

test('editor: game days must be named by date; nothing outside league/ and sessions/', async () => {
  const db = as('dad@example.com');
  await assertFails(db.doc('sessions/hello').set(SESSION));
  await assertFails(db.doc('league/other').set({ x: 1 }));
  await assertFails(db.doc('league/config').delete());
  await assertFails(db.doc('notes/anything').set({ x: 1 }));
});

test('email case does not matter (Dad@Example.com is dad@example.com)', async () => {
  await assertSucceeds(as('Dad@Example.com').doc('league/config').get());
  await assertSucceeds(as('Dad@Example.com').doc('league/config').set({ courts: 4 }));
});

test('an unverified email gets nothing, even if it is on the list', async () => {
  await assertFails(as('dad@example.com', false).doc('league/config').get());
});

test('an unknown role gets nothing', async () => {
  await assertFails(as('odd@example.com').doc('league/config').get());
});

test('the adapter\'s JSON fallback record (for list-inside-list data) is allowed', async () => {
  await assertSucceeds(as('dad@example.com').doc('sessions/2026-12-16').set({ __json: JSON.stringify({ rounds: [[1, 2], [3, 4]] }) }));
});

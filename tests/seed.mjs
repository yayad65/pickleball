// Fills the LOCAL emulator (never the real project) with a made-up league for trying the app in a browser:
// `npm run emulators` in one window, then `npm run seed`, then open http://127.0.0.1:5002/?emulators
// (the ?emulators part keeps the page off the real project).
//
// The league is stored the OLD way (one league/config record + game days), like the live site before
// the per-session split, so signing in as the owner also tests the automatic split.
//
// Sign in as (the emulator's sign-in page lets you type any of these):
//   owner@example.com   owner (an old-style { role: 'owner' } record, like the first owners on the live site)
//   ed1@example.com     editor of Fall 2026
//   spec1@example.com   spectator of Fall 2026
//   pat@example.com     regular player (automatic: Pat Lee's email on the roster)
//   sam@example.com     substitute on 2026-11-25 only (automatic: Sam Ruiz subbed for Hugo Ivy)
//   stranger@example.com  on no list: should see "this league is private"
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';

const names = ['Pat Lee', 'Alex Brown', 'Beth Green', 'Carlos Diaz', 'Dana Moore', 'Eli Ford', 'Gia Hart', 'Hugo Ivy', 'Sam Ruiz', 'Noel Park'];
const roster = Object.fromEntries(names.map((n, i) => ['p' + (i + 1), n]));
const emails = Object.fromEntries(names.slice(0, 9).map((n, i) => ['p' + (i + 1), n.split(' ')[0].toLowerCase() + '@example.com'])); // Noel has none
const g = (a, b, sa, sb) => ({ a, b, sa, sb });
const day1 = { date: '2026-11-18', seasonId: 's1', players: ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8'], out: [], rounds: [
  { games: [g(['p1', 'p2'], ['p3', 'p4'], 11, 7), g(['p5', 'p6'], ['p7', 'p8'], 9, 11)], sits: [], done: true },
  { games: [g(['p1', 'p3'], ['p5', 'p7'], 11, 4), g(['p2', 'p4'], ['p6', 'p8'], 11, 9)], sits: [], done: true }] };
const day2 = { date: '2026-11-25', seasonId: 's1', players: ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p9'], out: ['p8'], subs: { p9: 'p8' }, rounds: [
  { games: [g(['p1', 'p9'], ['p2', 'p3'], 11, 8), g(['p4', 'p5'], ['p6', 'p7'], 6, 11)], sits: [], done: true },
  { games: [{ a: ['p1', 'p4'], b: ['p9', 'p6'] }, { a: ['p2', 'p5'], b: ['p3', 'p7'] }], sits: [], done: false }] };
const config = { seasons: [{ id: 's1', name: 'Fall 2026', startDate: '2026-11-18', weeks: 5, days: [3] }], courts: 2, session: 120, per: 15,
  startTime: '09:00', roster, nextId: 11, emails, invite: { code: 'demo-not-a-real-code' }, onboarded: true };

const env = await initializeTestEnvironment({ projectId: 'demo-pickleball', firestore: { host: '127.0.0.1', port: 8080 } });
await env.clearFirestore();
await env.withSecurityRulesDisabled(async (c) => {
  const db = c.firestore();
  await db.doc('access/owner@example.com').set({ role: 'owner' });
  await db.doc('access/ed1@example.com').set({ editor: ['s1'], addedBy: 'owner@example.com' });
  await db.doc('access/spec1@example.com').set({ spectator: ['s1'], addedBy: 'owner@example.com' });
  await db.doc('league/config').set(config);
  await db.doc('sessions/2026-11-18').set(day1);
  await db.doc('sessions/2026-11-25').set(day2);
});
console.log('Seeded the emulator with a made-up league (old layout). Sign in as owner@example.com first to split it.');
process.exit(0);

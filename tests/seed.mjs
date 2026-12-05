// Puts pretend people on the access list in the LOCAL emulator (never the real project), for trying the
// app in a browser: `npm run emulators` in one window, then `npm run seed`, then open
// http://127.0.0.1:5002/?emulators (the ?emulators part keeps the page off the real project).
//   owner@example.com   owner   (editor, plus manages who has access)
//   dad@example.com     editor  (can change everything)
//   viewer@example.com  viewer  (can look, not change)
//   stranger@example.com is left off the list on purpose.
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';

const env = await initializeTestEnvironment({ projectId: 'demo-pickleball', firestore: { host: '127.0.0.1', port: 8080 } });
await env.withSecurityRulesDisabled(async (c) => {
  const db = c.firestore();
  await db.doc('access/owner@example.com').set({ role: 'owner' });
  await db.doc('access/dad@example.com').set({ role: 'editor' });
  await db.doc('access/viewer@example.com').set({ role: 'viewer' });
});
console.log('Seeded the emulator: owner@example.com (owner), dad@example.com (editor), viewer@example.com (viewer).');
process.exit(0);

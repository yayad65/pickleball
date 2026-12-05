// Shapes of the page-wide values cloud.js reads and sets, for TypeScript's checker only.

/** Set by firebase-config.js. */
interface PickleballFirebaseConfig {
  /** The web app settings from the Firebase console; null keeps the app saving on the phone only. */
  web: { apiKey: string; authDomain: string; projectId: string; appId: string; [k: string]: string } | null;
  /** Emulator ports, used only when the page is opened on this computer. */
  emulators?: { auth?: number; firestore?: number } | null;
  /** Extra host names that should use the shared league. */
  hosts?: string[];
}

/** What the app asks for (pickleball.html): window.claude.use('db' | 'user' | 'downloads'). */
interface ClaudeRuntime {
  use(name: string): Promise<unknown>;
}

/** Plain JSON-like record (league data, as stored). */
type Obj = Record<string, any>;

/** What the app (pickleball.html) works out for one session, for cloud.js to publish to players. */
interface PickleballPublished {
  /** Session ranking, regulars only, names only. */
  ranking: { seasonName: string; regulars: { rank: number; name: string }[] };
  /** Day rankings by date, like the app's day Standings: regulars ranked, subs ranked on their own,
   *  and the day's prize winner(s). Names only. */
  days: Record<string, { seasonName: string; regulars: { rank: number; name: string }[]; subs: { rank: number; name: string }[];
    prize: { name: string; sub: boolean }[] }>;
  /** Each player's own page, by lower-case email. */
  views: Record<string, Obj>;
}

/** Hooks the app offers cloud.js (pickleball.html sets window.pickleballLeague). */
interface PickleballLeagueHooks {
  /** Everything to publish for one session, or null if the session no longer exists. */
  views(seasonId: string): PickleballPublished | null;
  /** The session's regular player ids, by the app's own rules. */
  regulars(seasonId: string): string[];
}

interface Window {
  FIREBASE_CONFIG?: PickleballFirebaseConfig;
  claude?: ClaudeRuntime;
  pickleballLeague?: PickleballLeagueHooks;
}

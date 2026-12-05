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

interface Window {
  FIREBASE_CONFIG?: PickleballFirebaseConfig;
  claude?: ClaudeRuntime;
}

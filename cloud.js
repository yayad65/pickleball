/* cloud.js: shared, synced storage for the app through Firebase (Firestore + Google sign-in).

   The app was first written to run inside Claude, where `window.claude.use('db')` hands it a shared
   database and `window.claude.use('user')` says whether this person may change things. This file
   supplies those same two things on a normal website, backed by Cloud Firestore, so the app's own
   sync code (live updates, view-only mode, retry on a bad connection) runs unchanged.

   It only switches on where `firebase-config.js` set `window.FIREBASE_CONFIG` AND the page is served
   from Firebase Hosting (*.web.app / *.firebaseapp.com), a host listed in `hosts`, or this computer
   (localhost, for testing against the Firebase emulators). Anywhere else the app keeps saving on the
   phone as before.

   Who may see what (decided 2026-12-05; firestore.rules is the real lock, Google enforces it):
     owner      league-wide, sees and changes everything, manages access
     editor     per session (the app's multi-week season): runs that session's game days
     spectator  per session: sees that session, changes nothing
     player     automatic from a session's roster email: own page + session ranking (names only)
     substitute automatic from a game day's subs: own page for that day + that day's ranking
   A person can hold several roles and sees the sum of them.

   Rules decide per whole record, so the app's one settings record (`league/config` to the app) is
   stored split by audience and put back together here; see LeagueStore below. Player pages and
   rankings are worked out by the app (window.pickleballLeague) and written by the owner's or an
   editor's device whenever they save, since the free plan has no server code.

   Edit `src/cloud.js`, then run `python src/build_site.py`, which copies it to the site root.
   Plain JavaScript, type-checked by TypeScript through the JSDoc comments: `npm run typecheck` in tests/. */
// @ts-check

/** @typedef {typeof import('https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js')} FirestoreSDK */
/** @typedef {import('https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js').Firestore} Firestore */
/** @typedef {import('https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js').DocumentData} DocumentData */
/** @typedef {PickleballFirebaseConfig & { web: NonNullable<PickleballFirebaseConfig['web']> }} LiveConfig */
/** @typedef {{ fromCache: boolean, hasPendingWrites: boolean }} Meta */
/** One person's roles. `legacy` is an old-style role word ('editor', 'viewer', ...) that grants nothing now. */
/** @typedef {{ owner: boolean, editor: string[], spectator: string[], legacy: string }} Roles */
/** @typedef {Roles & { email: string, addedBy: string }} AccessEntry */
/** An Error carrying a code the app understands, plus Firestore's own code for the console. */
/** @typedef {Error & { code?: string, firestoreCode?: string }} CodedError */
/**
 * What the screens drawn over the app need.
 * @typedef {{ error?: unknown, email?: string, signIn?: () => Promise<unknown>, leave?: () => Promise<void> }} GateOptions
 */

(function () {
  'use strict';
  var cfg = window.FIREBASE_CONFIG;
  var host = location.hostname;
  var onThisPC = host === 'localhost' || host === '127.0.0.1';
  var onFirebaseHosting = /\.(web\.app|firebaseapp\.com)$/.test(host);
  if (window.claude || !cfg || !cfg.web) return;
  if (!(onThisPC || onFirebaseHosting || (cfg.hosts || []).indexOf(host) >= 0)) return;
  /** @type {LiveConfig} */
  var CFG = { web: cfg.web, emulators: cfg.emulators, hosts: cfg.hosts };

  var LOCAL_KEY = 'pickleball-league-v2'; // the app's own copy on this device (see LOCAL in pickleball.html)
  var EMAIL_RE = /^[^@\/~\s]+@[^@\/~\s]+\.[^@\/~\s]+$/; // same shape firestore.rules requires (~ joins page names)
  var ready = start(CFG);
  ready.catch(function (e) { console.error('[cloud] could not start', e); });

  window.claude = {
    use: function (name) {
      return ready.then(function (api) {
        if (api[name]) return api[name];
        throw coded('Not available here: ' + name, 'unsupported');
      });
    }
  };

  /* ---------- start-up: sign in, find this person's roles, hand the app its database ---------- */
  /**
   * @param {LiveConfig} CFG
   * @returns {Promise<Record<string, unknown>>} the things the app may ask for: db and user
   */
  async function start(CFG) {
    // Full addresses (not SDK + name) so the type checker can map each one to the Firebase package's types.
    var mods = await Promise.all([
      import('https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js'),
      import('https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js'),
      import('https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js')
    ]);
    var A = mods[0], Au = mods[1], F = mods[2];
    // On Firebase Hosting the sign-in pages are served from this same address (/__/auth/...). Using it as
    // authDomain keeps Google sign-in working in browsers that block cross-site storage (Safari, Firefox).
    // That address must also be on the Google OAuth client's "Authorized redirect URIs" (FIREBASE-SETUP.md).
    // Testing on this computer: `?emulators` in the address (or `emulators` in the config) uses the local
    // Firebase emulators and the pretend "demo-pickleball" project, never the real one.
    var emu = onThisPC && (CFG.emulators || /[?&]emulators\b/.test(location.search)) ? (CFG.emulators || {}) : null;
    var web = emu ? { apiKey: 'demo-api-key', authDomain: 'demo-pickleball.firebaseapp.com', projectId: 'demo-pickleball', appId: 'demo-app' }
      : Object.assign({}, CFG.web, onFirebaseHosting ? { authDomain: location.host } : {});
    var app = A.initializeApp(web);
    var auth = Au.getAuth(app);
    var fs = F.initializeFirestore(app, {
      ignoreUndefinedProperties: true, // a blank field would otherwise fail the save ("invalid-argument")
      localCache: F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() }) // works offline at the courts
    });
    if (emu) {
      // Same host name as the page (localhost or 127.0.0.1): browsers count the two as different sites, and
      // redirect sign-in silently loses its result across sites (tested 2026-12-05).
      Au.connectAuthEmulator(auth, 'http://' + host + ':' + (emu.auth || 9099), { disableWarnings: true });
      F.connectFirestoreEmulator(fs, host, emu.firestore || 8080);
    }

    /** @type {unknown} */
    var redirectError = null;
    try { await Au.getRedirectResult(auth); } catch (e) { redirectError = e; }
    /** @type {import('https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js').User} */
    var user = await new Promise(function (resolve) {
      var off = Au.onAuthStateChanged(auth, function (u) {
        if (u) { off(); hideGate(); resolve(u); return; }
        gate('signin', { error: redirectError, signIn: function () {
          var p = new Au.GoogleAuthProvider(); p.setCustomParameters({ prompt: 'select_account' });
          return Au.signInWithRedirect(auth, p);
        } });
      });
    });
    var email = String(user.email || '').toLowerCase();

    /** Sign out and wipe this device's copy, so a shared phone keeps nothing. */
    async function leave() {
      try { await Au.signOut(auth); } catch (e) {}
      try { await F.terminate(fs); await F.clearIndexedDbPersistence(fs); } catch (e) {}
      try { localStorage.removeItem(LOCAL_KEY); } catch (e) {}
      location.reload();
    }

    // Granted roles: access/<email>. The rules let each signed-in person read their own record.
    /** @type {Roles} */
    var roles = { owner: false, editor: [], spectator: [], legacy: '' };
    try {
      var snap = await F.getDoc(F.doc(fs, 'access', email));
      if (snap.exists()) roles = readRoles(snap.data());
    } catch (e) {
      if (codeOf(e) !== 'permission-denied') { gate('error', { email: email, error: e, leave: leave }); return never(); }
    }
    // Automatic roles: a page in any session means this person is on a roster (player) or subbed (substitute).
    var hasPage = false;
    try {
      var mine = await F.getDocs(F.query(F.collection(fs, 'playerViews'), F.where('email', '==', email), F.limit(1)));
      hasPage = !mine.empty;
    } catch (e) {
      if (codeOf(e) !== 'permission-denied') console.warn('[cloud] could not look for a player page', e);
    }
    var staff = roles.owner || roles.editor.length > 0 || roles.spectator.length > 0;
    if (!staff && !hasPage) { gate('denied', { email: email, leave: leave }); return never(); }
    if (!staff) { hideSplash(); playerPage(F, fs, email, leave, null); return never(); }

    var store = makeLeagueStore(F, fs, email, roles);
    var canWrite = roles.owner || roles.editor.length > 0;
    return {
      db: store.db,
      user: {
        email: email,
        name: user.displayName || email,
        role: roles.owner ? 'owner' : roles.editor.length ? 'editor' : 'spectator',
        roles: roles,
        /** True for owners: they create and delete sessions, restore backups and hold the Sheet link. */
        owner: roles.owner,
        /** @param {string} what */
        can: function (what) {
          return Promise.resolve(what === 'data.write' ? canWrite : what === 'league.manage' ? roles.owner : true);
        },
        signOut: leave,
        /** Owners only: the "Manage who has access" panel. */
        manageAccess: roles.owner ? function () { accessPanel(makeAccess(F, fs, email), email, store.seasonList); } : undefined,
        /** People who also play: their own page, drawn over the app. */
        myGames: hasPage ? function () { playerPage(F, fs, email, leave, function () {}); } : undefined
      }
    };
  }

  /** @param {DocumentData | undefined} d @returns {Roles} */
  function readRoles(d) {
    d = d || {};
    var legacy = typeof d.role === 'string' ? d.role : '';
    return {
      owner: d.owner === true || legacy === 'owner',
      editor: strList(d.editor),
      spectator: strList(d.spectator),
      legacy: legacy && legacy !== 'owner' ? legacy : ''
    };
  }
  /** @param {unknown} v @returns {string[]} */
  function strList(v) { return Array.isArray(v) ? v.filter(function (x) { return typeof x === 'string'; }) : []; }
  /** The app's opening animation; a player-only page replaces the app, so take it away. */
  function hideSplash() { var sp = document.getElementById('splash'); if (sp) sp.remove(); }

  /* ---------- the access list (owners only; firestore.rules enforces it) ---------- */
  /**
   * @param {FirestoreSDK} F
   * @param {Firestore} fs
   * @param {string} me the signed-in owner's email
   */
  function makeAccess(F, fs, me) {
    return {
      /** @returns {Promise<AccessEntry[]>} everyone: owners first, then by email */
      list: async function () {
        var q = await F.getDocs(F.collection(fs, 'access'));
        return q.docs.map(function (d) {
          var x = d.data();
          return Object.assign({ email: d.id, addedBy: String(x.addedBy || '') }, readRoles(x));
        }).sort(function (a, b) { return (Number(b.owner) - Number(a.owner)) || (a.email < b.email ? -1 : 1); });
      },
      /** @param {string} who @param {{ owner: boolean, editor: string[], spectator: string[] }} r */
      set: function (who, r) {
        return F.setDoc(F.doc(fs, 'access', who), { owner: r.owner, editor: r.editor, spectator: r.spectator, addedBy: me });
      },
      /** @param {string} who */
      remove: function (who) { return F.deleteDoc(F.doc(fs, 'access', who)); }
    };
  }

  /** The app keeps waiting behind the message screen. @returns {Promise<never>} */
  function never() { return new Promise(function () {}); }

  /* ---------- the league, split by audience and put back together ----------
     The app reads and writes one settings object (cfg). It is stored as:
       league/settings        everything not listed below (courts, times, columns, nextId, ...)
       league/private         { invite }: the Google Sheet link code (owners)
       league/unassigned      { people: { id: { name, hidden?, email? } } }: players in no session yet (owners)
       seasons/<id>           { def: the session, people: { id: { name, hidden? } }, avail, yes } for its dates
       seasonEmails/<id>      { emails: { id: email } } for its players
     A player belongs to a session when they are its regular, played or were marked in/out on one of its
     game days, or were added to it. Someone in two sessions is stored in both. Game days stay in
     sessions/<date> as before. Owners still see the old all-in-one league/config until the first save
     after this change has split it (it is kept afterwards as a backup). */
  var CFG_SPLIT_KEYS = ['seasons', 'roster', 'emails', 'hidden', 'avail', 'yes', 'invite'];
  /**
   * @param {FirestoreSDK} F
   * @param {Firestore} fs
   * @param {string} me
   * @param {Roles} roles
   */
  function makeLeagueStore(F, fs, me, roles) {
    var owner = roles.owner;
    /** Sessions this person sees; null means all of them (owners). */
    var visible = owner ? null : uniq(roles.editor.concat(roles.spectator));
    /** @param {string} s */
    function writable(s) { return owner || roles.editor.indexOf(s) >= 0; }
    var anyWriter = owner || roles.editor.length > 0;

    /** Latest copy of each stored part, by path; null = known to be missing. @type {Record<string, Obj | null>} */
    var parts = {};
    /** What is on the server for each part (stable JSON), so saves only write what changed. @type {Record<string, string>} */
    var known = {};
    /** Game days this device knows of, by date (from the listeners and from our own saves). @type {Record<string, Obj>} */
    var days = {};

    /* --- putting cfg back together --- */
    function seasonParts() {
      return Object.keys(parts).filter(function (p) { return p.indexOf('seasons/') === 0 && parts[p]; });
    }
    function hasData() {
      return !!parts['league/settings'] || seasonParts().length > 0 || (owner && !!parts['league/config']);
    }
    /** @returns {Obj} */
    function merged() {
      var legacy = owner ? parts['league/config'] : null;
      if (legacy && !parts['league/settings'] && !seasonParts().length) return clone(legacy); // not split yet
      /** @type {Obj} */
      var c = clone(parts['league/settings'] || {});
      /** @type {Obj[]} */
      var defs = [];
      /** @type {Obj} */ var roster = {};
      /** @type {Obj} */ var hidden = {};
      /** @type {Obj} */ var emails = {};
      /** @type {Obj} */ var avail = {};
      /** @type {Obj} */ var yes = {};
      /** @param {Obj | null | undefined} people */
      function addPeople(people) {
        Object.keys(people || {}).forEach(function (id) {
          var p = /** @type {Obj} */ (people)[id] || {};
          roster[id] = String(p.name || '');
          if (p.hidden) hidden[id] = true;
          if (typeof p.email === 'string' && p.email) emails[id] = p.email; // only league/unassigned carries these
        });
      }
      seasonParts().forEach(function (p) {
        var s = /** @type {Obj} */ (parts[p]);
        if (s.def) defs.push(clone(s.def));
        addPeople(s.people);
        Object.assign(avail, clone(s.avail || {}));
        Object.assign(yes, clone(s.yes || {}));
        var em = parts['seasonEmails/' + p.slice(8)];
        if (em) Object.assign(emails, clone(em.emails || {}));
      });
      if (owner) {
        var un = parts['league/unassigned'];
        if (un) addPeople(un.people);
        var priv = parts['league/private'];
        if (priv && priv.invite) c.invite = clone(priv.invite);
      }
      c.seasons = defs.sort(function (a, b) { return a.startDate < b.startDate ? -1 : a.startDate > b.startDate ? 1 : 0; });
      c.roster = roster;
      if (Object.keys(hidden).length) c.hidden = hidden;
      if (Object.keys(emails).length) c.emails = emails;
      if (Object.keys(avail).length) c.avail = avail;
      if (Object.keys(yes).length) c.yes = yes;
      if (!c.seasons.length) delete c.seasons; // the app's migrate() supplies a first session
      return c;
    }

    /* --- splitting cfg for a save --- */
    /** @param {Obj} c @param {string} date */
    function seasonOfDate(c, date) {
      var d = days[date];
      if (d && d.seasonId) return String(d.seasonId);
      /** @type {Obj[]} */
      var ss = (c.seasons || []).slice().sort(function (/** @type {Obj} */ a, /** @type {Obj} */ b) { return a.startDate < b.startDate ? -1 : 1; });
      var hit = ss.filter(function (s) { return s.startDate <= date; }).pop() || ss[0];
      return hit ? String(hit.id) : '';
    }
    /** Player ids belonging to each session. @param {Obj} c @returns {Record<string, Set<string>>} */
    function members(c) {
      /** @type {Record<string, Set<string>>} */
      var m = {};
      /** @type {Obj[]} */
      var seasons = c.seasons || [];
      seasons.forEach(function (s) { m[s.id] = new Set(); });
      /** @param {string} sid @param {unknown} v */
      function add(sid, v) {
        if (!m[sid]) return;
        if (Array.isArray(v)) v.forEach(function (x) { add(sid, x); });
        else if (typeof v === 'string' && v && v !== 'none') m[sid].add(v);
      }
      var hooks = window.pickleballLeague;
      seasons.forEach(function (s) {
        add(s.id, s.regulars);
        add(s.id, Object.keys(s.joined || {}));
        if (hooks) { try { add(s.id, hooks.regulars(s.id)); } catch (e) {} }
      });
      Object.keys(days).forEach(function (date) {
        var d = days[date], sid = String(d.seasonId || (seasons[0] && seasons[0].id) || '');
        add(sid, d.players); add(sid, d.out);
        add(sid, Object.keys(d.subs || {})); add(sid, Object.keys(d.subs || {}).map(function (k) { return d.subs[k]; }));
      });
      [c.avail || {}, c.yes || {}].forEach(function (byDate) {
        Object.keys(byDate).forEach(function (date) {
          var v = byDate[date], sid = seasonOfDate(c, date);
          if (Array.isArray(v)) add(sid, v);
          else if (v && typeof v === 'object') Object.keys(v).forEach(function (k) { add(sid, v[k]); });
        });
      });
      return m;
    }
    /** The records this person may write for this cfg, by path. @param {Obj} c @returns {Record<string, Obj>} */
    function split(c) {
      /** @type {Record<string, Obj>} */
      var out = {};
      /** @type {Obj} */
      var settings = {};
      Object.keys(c).forEach(function (k) { if (CFG_SPLIT_KEYS.indexOf(k) < 0) settings[k] = c[k]; });
      if (anyWriter) out['league/settings'] = settings;
      if (owner) out['league/private'] = c.invite ? { invite: c.invite } : {};

      var m = members(c), roster = c.roster || {}, hidden = c.hidden || {}, emails = c.emails || {};
      /** @type {Obj[]} */
      var seasons = c.seasons || [];
      var placed = new Set();
      Object.keys(m).forEach(function (sid) { m[sid].forEach(function (id) { placed.add(id); }); });
      // Players in no session yet: owners keep them apart; an editor's new ones go to the sessions they run.
      var loose = Object.keys(roster).filter(function (id) { return !placed.has(id); });
      if (!owner) loose.forEach(function (id) { roles.editor.forEach(function (sid) { if (m[sid]) m[sid].add(id); }); });

      seasons.forEach(function (s) {
        if (!writable(String(s.id))) return;
        var sid = String(s.id);
        /** @type {Obj} */ var people = {};
        /** @type {Obj} */ var em = {};
        m[sid].forEach(function (id) {
          if (roster[id] == null) return;
          people[id] = hidden[id] ? { name: roster[id], hidden: true } : { name: roster[id] };
          if (emails[id]) em[id] = emails[id];
        });
        /** @param {Obj} byDate */
        function mine(byDate) {
          /** @type {Obj} */ var o = {};
          Object.keys(byDate || {}).forEach(function (date) { if (seasonOfDate(c, date) === sid) o[date] = byDate[date]; });
          return o;
        }
        out['seasons/' + sid] = { def: s, people: people, avail: mine(c.avail), yes: mine(c.yes) };
        out['seasonEmails/' + sid] = { emails: em };
      });
      if (owner) {
        /** @type {Obj} */ var un = {};
        // Their emails ride along here (owners only), e.g. a sub picked for a coming week, who joins a
        // session's records only once that week's schedule is built.
        loose.forEach(function (id) {
          /** @type {Obj} */ var p = { name: roster[id] };
          if (hidden[id]) p.hidden = true;
          if (emails[id]) p.email = emails[id];
          un[id] = p;
        });
        out['league/unassigned'] = { people: un };
      }
      return out;
    }
    /** Save the app's whole settings object. @param {unknown} data */
    async function writeCfg(data) {
      var c = /** @type {Obj} */ (JSON.parse(JSON.stringify(data)));
      var want = split(c);
      /** @type {Promise<unknown>[]} */
      var jobs = [];
      Object.keys(want).forEach(function (path) {
        var j = stable(want[path]);
        if (known[path] === j) return;
        known[path] = j;
        jobs.push(F.setDoc(F.doc(fs, path), encode(want[path])));
      });
      if (owner) {
        // Sessions deleted in the app: remove their records (and, through publish, their pages).
        var keep = new Set((c.seasons || []).map(function (/** @type {Obj} */ s) { return String(s.id); }));
        seasonParts().forEach(function (p) {
          var sid = p.slice(8);
          if (keep.has(sid)) return;
          delete known[p]; delete known['seasonEmails/' + sid];
          jobs.push(F.deleteDoc(F.doc(fs, p)), F.deleteDoc(F.doc(fs, 'seasonEmails/' + sid)), F.deleteDoc(F.doc(fs, 'rankings/' + sid)));
          schedulePublish(sid);
        });
      }
      await Promise.all(jobs);
      (c.seasons || []).forEach(function (/** @type {Obj} */ s) { schedulePublish(String(s.id)); });
    }

    /* --- owners: show the old all-in-one record until it has been split --- */
    var migrated = false;
    async function migrateOnce() {
      if (!owner || migrated) return;
      migrated = true;
      try {
        var s = await F.getDocFromServer(F.doc(fs, 'league/settings'));
        if (s.exists()) return;
        var old = await F.getDocFromServer(F.doc(fs, 'league/config'));
        if (!old.exists()) return;
        var all = await F.getDocsFromServer(F.collection(fs, 'sessions'));
        all.docs.forEach(function (d) { days[d.id] = /** @type {Obj} */ (decode(d.data())); });
        await writeCfg(decode(old.data()));
        console.info('[cloud] split league/config into per-session records (league/config kept as a backup)');
      } catch (e) { migrated = false; console.warn('[cloud] will split league/config later:', e); }
    }

    /* --- publishing player pages and rankings (owners and editors) --- */
    /** @type {Record<string, ReturnType<typeof setTimeout>>} */
    var pubTimers = {};
    /** What is published per session: path -> stable JSON. @type {Record<string, Record<string, string>>} */
    var published = {};
    /** @param {string} sid */
    function schedulePublish(sid) {
      if (!sid || !writable(sid)) return;
      clearTimeout(pubTimers[sid]);
      pubTimers[sid] = setTimeout(function () { publish(sid).catch(function (e) { console.warn('[cloud] player pages not updated:', e); }); }, 1500);
    }
    /** @param {string} sid */
    async function publish(sid) {
      var hooks = window.pickleballLeague;
      if (!hooks) return;
      if (!published[sid]) {
        // First time this visit: learn what is already out there, so stale pages can be removed.
        /** @type {Record<string, string>} */
        var have = {};
        var qs = await Promise.all([
          F.getDocs(F.query(F.collection(fs, 'playerViews'), F.where('seasonId', '==', sid))),
          F.getDocs(F.query(F.collection(fs, 'dayRankings'), F.where('seasonId', '==', sid)))
        ]);
        qs[0].docs.forEach(function (d) { have['playerViews/' + d.id] = stable(d.data()); });
        qs[1].docs.forEach(function (d) { have['dayRankings/' + d.id] = stable(d.data()); });
        var r = await F.getDoc(F.doc(fs, 'rankings', sid)).catch(function () { return null; });
        if (r && r.exists()) have['rankings/' + sid] = stable(r.data());
        published[sid] = have;
      }
      var out = hooks.views(sid);
      /** @type {Record<string, Obj>} */
      var want = {};
      if (out) {
        var o = out; // a plain variable, so the type checker keeps knowing it isn't null inside the loops
        want['rankings/' + sid] = Object.assign({ seasonId: sid }, o.ranking);
        Object.keys(o.days).forEach(function (date) { want['dayRankings/' + date] = Object.assign({ seasonId: sid, date: date }, o.days[date]); });
        Object.keys(o.views).forEach(function (em) {
          if (EMAIL_RE.test(em)) want['playerViews/' + sid + '~' + em] = Object.assign({}, o.views[em], { seasonId: sid, email: em });
        });
      }
      var pub = published[sid];
      /** @type {Promise<unknown>[]} */
      var jobs = [];
      Object.keys(want).forEach(function (path) {
        var j = stable(JSON.parse(JSON.stringify(want[path])));
        if (pub[path] === j) return;
        pub[path] = j;
        jobs.push(F.setDoc(F.doc(fs, path), encode(want[path])));
      });
      Object.keys(pub).forEach(function (path) {
        if (want[path]) return;
        delete pub[path];
        jobs.push(F.deleteDoc(F.doc(fs, path)));
      });
      await Promise.all(jobs);
    }

    /* --- the database, shaped the way the app already uses it --- */
    /**
     * @param {(snap: Obj) => void} next
     * @param {((e: CodedError) => void) | undefined} fail
     */
    function watchSettings(next, fail) {
      /** @type {Record<string, { loaded: boolean, fromCache: boolean }>} */
      var srcs = {};
      /** @type {(() => void)[]} */
      var offs = [];
      function emit() {
        var keys = Object.keys(srcs);
        if (keys.some(function (k) { return !srcs[k].loaded; })) return;
        var fromCache = keys.some(function (k) { return srcs[k].fromCache; });
        var c = merged();
        next({ id: 'config', exists: hasData(), data: function () { return clone(c); }, metadata: { fromCache: fromCache, hasPendingWrites: false } });
      }
      /** @param {unknown} e */
      function bad(e) { if (fail) fail(mapError(e)); }
      /** @param {string} path */
      function watchDoc(path) {
        srcs[path] = { loaded: false, fromCache: true };
        offs.push(F.onSnapshot(F.doc(fs, path), { includeMetadataChanges: true }, function (s) {
          parts[path] = s.exists() ? /** @type {Obj} */ (decode(s.data())) : null;
          known[path] = parts[path] ? stable(parts[path]) : '';
          srcs[path] = { loaded: true, fromCache: s.metadata.fromCache };
          emit();
        }, bad));
      }
      /** @param {string} name */
      function watchAll(name) {
        srcs[name] = { loaded: false, fromCache: true };
        offs.push(F.onSnapshot(F.collection(fs, name), { includeMetadataChanges: true }, function (q) {
          q.docChanges().forEach(function (ch) {
            var p = name + '/' + ch.doc.id;
            if (ch.type === 'removed') { delete parts[p]; delete known[p]; return; }
            parts[p] = /** @type {Obj} */ (decode(ch.doc.data())); known[p] = stable(parts[p]);
          });
          srcs[name] = { loaded: true, fromCache: q.metadata.fromCache };
          emit();
        }, bad));
      }
      watchDoc('league/settings');
      if (owner) {
        ['league/private', 'league/unassigned', 'league/config'].forEach(watchDoc);
        watchAll('seasons'); watchAll('seasonEmails');
        migrateOnce();
      } else {
        (visible || []).forEach(function (sid) {
          watchDoc('seasons/' + sid);
          if (writable(sid)) watchDoc('seasonEmails/' + sid);
        });
      }
      return function () { offs.forEach(function (o) { o(); }); };
    }
    /**
     * @param {(q: Obj) => void} next
     * @param {((e: CodedError) => void) | undefined} fail
     */
    function watchDays(next, fail) {
      /** @type {Record<string, { loaded: boolean, fromCache: boolean }>} */
      var srcs = {};
      /** @type {(() => void)[]} */
      var offs = [];
      var firstServer = false;
      /** @param {string} key @param {any} ref */
      function attach(key, ref) {
        srcs[key] = { loaded: false, fromCache: true };
        offs.push(F.onSnapshot(ref, { includeMetadataChanges: true }, function (/** @type {any} */ q) {
          /** @type {Obj[]} */
          var changes = q.docChanges().map(function (/** @type {any} */ ch) {
            var d = /** @type {Obj} */ (decode(ch.doc.data()));
            if (ch.type === 'removed') delete days[ch.doc.id]; else days[ch.doc.id] = d;
            return { type: ch.type, doc: { id: ch.doc.id, data: function () { return d; } } };
          });
          srcs[key] = { loaded: true, fromCache: q.metadata.fromCache };
          var keys = Object.keys(srcs);
          var all = keys.every(function (k) { return srcs[k].loaded; });
          var cached = !all || keys.some(function (k) { return srcs[k].fromCache; });
          next({ metadata: { fromCache: cached, hasPendingWrites: false }, docChanges: function () { return changes; } });
          if (all && !cached && !firstServer) {
            firstServer = true; // bring every page this person maintains up to date once per visit
            (owner ? seasonParts().map(function (p) { return p.slice(8); }) : roles.editor).forEach(schedulePublish);
          }
        }, function (/** @type {unknown} */ e) { if (fail) fail(mapError(e)); }));
      }
      var col = F.collection(fs, 'sessions');
      if (owner) attach('all', col);
      else (visible || []).forEach(function (sid) { attach(sid, F.query(col, F.where('seasonId', '==', sid))); });
      if (!Object.keys(srcs).length) next({ metadata: { fromCache: false, hasPendingWrites: false }, docChanges: function () { return []; } });
      return function () { offs.forEach(function (o) { o(); }); };
    }

    /* Who belongs to a session comes partly from its game days (a sub joins it by playing one), and the app
       saves its settings just before the day. So after a day is saved or deleted, split the league as it is
       stored now (merged(), which already holds other phones' changes, so nothing of theirs is undone) again:
       writeCfg writes only the records that changed, usually none, and otherwise moves a new sub's name and
       email into that session's records, where its editors can read them. */
    function resplit() {
      if (!anyWriter || !parts['league/settings']) return; // nothing to move before the first split
      writeCfg(merged()).catch(function (e) { console.warn('[cloud] could not update the session players:', e); });
    }

    var db = {
      /** @param {string} path 'league/config' (the whole settings object) or 'sessions/<date>' */
      doc: function (path) {
        if (path === 'league/config') {
          return {
            /** @param {unknown} data */
            set: function (data) { return writeCfg(data).catch(rethrow); },
            delete: function () { return Promise.reject(coded('The league settings are never deleted.', 'failed')); },
            /** @param {(snap: Obj) => void} next @param {(e: CodedError) => void} [fail] */
            onSnapshot: function (next, fail) { return watchSettings(next, fail); }
          };
        }
        var date = path.indexOf('sessions/') === 0 ? path.slice(9) : '';
        var ref = F.doc(fs, path);
        return {
          /** @param {unknown} data */
          set: function (data) {
            var d = /** @type {Obj} */ (JSON.parse(JSON.stringify(data)));
            var before = days[date];
            if (date) days[date] = d;
            return F.setDoc(ref, encode(d)).then(function () {
              resplit();
              schedulePublish(String(d.seasonId || ''));
              if (before && before.seasonId !== d.seasonId) schedulePublish(String(before.seasonId || ''));
            }).catch(rethrow);
          },
          delete: function () {
            var before = days[date];
            if (date) delete days[date];
            return F.deleteDoc(ref).then(function () { resplit(); if (before) schedulePublish(String(before.seasonId || '')); }).catch(rethrow);
          },
          /** @param {(snap: Obj) => void} next @param {(e: CodedError) => void} [fail] */
          onSnapshot: function (next, fail) {
            return F.onSnapshot(ref, { includeMetadataChanges: true }, function (s) {
              next({ id: s.id, exists: s.exists(), data: function () { return decode(s.data()); }, metadata: s.metadata });
            }, function (e) { if (fail) fail(mapError(e)); });
          }
        };
      },
      /** @param {string} path 'sessions' */
      collection: function (path) {
        if (path !== 'sessions') throw coded('Unknown collection: ' + path, 'unsupported');
        return {
          /** @param {(q: Obj) => void} next @param {(e: CodedError) => void} [fail] */
          onSnapshot: function (next, fail) { return watchDays(next, fail); }
        };
      }
    };
    return {
      db: db,
      /** Sessions this owner can grant roles in: id and name. @returns {{ id: string, name: string, startDate: string }[]} */
      seasonList: function () {
        /** @type {Obj[]} */
        var ss = merged().seasons || [];
        return ss.map(function (s) { return { id: String(s.id), name: String(s.name || s.id), startDate: String(s.startDate || '') }; });
      }
    };
  }

  /* ---------- small helpers ---------- */
  /** @param {string[]} a */
  function uniq(a) { return a.filter(function (x, i) { return a.indexOf(x) === i; }); }
  /** @template T @param {T} o @returns {T} */
  function clone(o) { return o == null ? o : JSON.parse(JSON.stringify(o)); }
  /** JSON with object keys in a fixed order, so the same data always compares equal. @param {unknown} v */
  function stable(v) {
    /** @param {unknown} x @returns {unknown} */
    function sortKeys(x) {
      if (Array.isArray(x)) return x.map(sortKeys);
      if (x && typeof x === 'object') {
        var o = /** @type {Obj} */ (x);
        /** @type {Obj} */ var out = {};
        Object.keys(o).sort().forEach(function (k) { if (o[k] !== undefined) out[k] = sortKeys(o[k]); });
        return out;
      }
      return x;
    }
    return JSON.stringify(sortKeys(v));
  }

  /* Firestore stores lists and maps, but not a list directly inside a list. The saved rounds don't have
     one today; if a later change adds one, the record is stored as JSON text instead of failing to save.
     The fields the security rules look at (seasonId, email, date) stay outside the text. */
  /**
   * @param {unknown} data
   * @returns {DocumentData}
   */
  function encode(data) {
    /** @type {DocumentData} */
    var plain = JSON.parse(JSON.stringify(data)); // same result the phone-only save gives (drops undefined, functions)
    if (!hasListInList(plain, false)) return plain;
    /** @type {DocumentData} */
    var out = { __json: JSON.stringify(plain) };
    ['seasonId', 'email', 'date'].forEach(function (k) { if (typeof plain[k] === 'string') out[k] = plain[k]; });
    return out;
  }
  /**
   * @param {DocumentData | undefined} d
   * @returns {DocumentData | undefined}
   */
  function decode(d) { return d && typeof d.__json === 'string' ? JSON.parse(d.__json) : d; }
  /**
   * @param {unknown} v
   * @param {boolean} insideList
   * @returns {boolean}
   */
  function hasListInList(v, insideList) {
    if (Array.isArray(v)) return insideList || v.some(function (x) { return hasListInList(x, true); });
    if (v && typeof v === 'object') {
      var o = /** @type {Record<string, unknown>} */ (v);
      return Object.keys(o).some(function (k) { return hasListInList(o[k], false); });
    }
    return false;
  }

  /**
   * @param {string} message
   * @param {string} code
   * @returns {CodedError}
   */
  function coded(message, code) {
    /** @type {CodedError} */
    var e = new Error(message); e.code = code; return e;
  }
  /** The `code` of an error-like value, or '' when there is none. @param {unknown} e */
  function codeOf(e) {
    return e && typeof e === 'object' && 'code' in e ? String(e.code) : '';
  }

  /* The app reacts to these error codes (pickleball.html, flush): 'invalid_argument' turns it view-only,
     'quota_exceeded' says storage is full, 'unavailable' retries once. Firestore names them differently. */
  /**
   * @param {unknown} e
   * @returns {CodedError}
   */
  function mapError(e) {
    var code = codeOf(e), msg = e instanceof Error ? e.message : 'Firestore error';
    var out = coded(msg, code === 'permission-denied' ? 'invalid_argument'
      : code === 'resource-exhausted' ? 'quota_exceeded'
      : code === 'unavailable' ? 'unavailable'
      : 'failed'); // includes Firestore's own 'invalid-argument' (e.g. a record over 1 MiB): show "Not saved", not view-only
    out.firestoreCode = code;
    console.warn('[cloud]', code, msg);
    return out;
  }
  /** @param {unknown} e @returns {never} */
  function rethrow(e) { throw mapError(e); }

  /* ---------- the sign-in / no-access screen, drawn over the app ---------- */
  /** @type {HTMLDivElement | null} */
  var gateEl = null;
  function hideGate() { if (gateEl) { gateEl.remove(); gateEl = null; } }
  /** @type {Record<string, string>} */
  var ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  /** @param {unknown} s */
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return ENTITIES[c] || c; }); }
  var BASE_CSS = 'font-family:Outfit,Arial,Helvetica,sans-serif;color:#1C2440';
  /**
   * @param {'signin' | 'denied' | 'error'} kind
   * @param {GateOptions} o
   */
  function gate(kind, o) {
    hideGate();
    var title = 'Dink &amp; Drive', body = '', btn = '', btn2 = '';
    if (kind === 'signin') {
      body = '<p>The league is shared between the organizer’s devices and invited players. Sign in with Google to see it.</p>' +
        (o.error ? '<p class="cg-err">Sign-in didn’t finish (' + esc(codeOf(o.error) || (o.error instanceof Error ? o.error.message : 'unknown')) + '). Please try again.</p>' : '');
      btn = '<button type="button" class="cg-pri" data-cg="go">Sign in with Google</button>';
    } else if (kind === 'denied') {
      body = '<p>You’re signed in as <b>' + esc(o.email) + '</b>, but this league is private and that address isn’t on its list or on a player list.</p>' +
        '<p>Ask the organizer to add it, or sign in with a different Google account.</p>';
      btn = '<button type="button" class="cg-pri" data-cg="out">Use a different account</button>';
    } else {
      body = '<p>Couldn’t check your access just now (' + esc(codeOf(o.error) || (o.error instanceof Error ? o.error.message : 'unknown')) + ').</p><p>Check the connection and try again.</p>';
      btn = '<button type="button" class="cg-pri" data-cg="again">Try again</button>';
      btn2 = '<button type="button" class="cg-sec" data-cg="out">Sign out</button>';
    }
    var el = document.createElement('div');
    el.className = 'cloudgate';
    el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', 'Sign in');
    el.innerHTML = '<style>' +
      '.cloudgate{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:20px;background:#EEF0F4;' + BASE_CSS + '}' +
      '.cloudgate .cg-card{background:#fff;border-radius:22px;padding:24px;max-width:380px;width:100%;box-shadow:0 2px 0 #D4D8E0,0 16px 28px -14px rgba(28,40,80,.4);display:flex;flex-direction:column;gap:12px}' +
      '.cloudgate h1{margin:0;font-size:26px}.cloudgate p{margin:0;line-height:1.45;font-size:16px}.cloudgate .cg-err{color:#A3302A;font-weight:600}' +
      '.cloudgate button{font:inherit;font-weight:700;font-size:17px;border:0;border-radius:999px;min-height:50px;padding:12px 18px;cursor:pointer;width:100%}' +
      '.cloudgate .cg-pri{background:#22408E;color:#fff}.cloudgate .cg-sec{background:#EEF1F6;color:#22408E}.cloudgate button:disabled{opacity:.6}' +
      '</style><div class="cg-card"><h1>' + title + '</h1>' + body + btn + btn2 + '</div>';
    el.addEventListener('click', function (ev) {
      var t = ev.target;
      if (!(t instanceof Element)) return;
      var b = t.closest('button[data-cg]');
      if (!(b instanceof HTMLButtonElement)) return;
      var a = b.getAttribute('data-cg');
      if (a === 'go' && o.signIn) {
        var signIn = o.signIn;
        b.disabled = true; b.textContent = 'Opening Google…';
        signIn().catch(function (e) { gate('signin', { error: e, signIn: signIn }); });
      } else if (a === 'out' && o.leave) { b.disabled = true; o.leave(); }
      else if (a === 'again') { location.reload(); }
    });
    gateEl = el;
    (document.body || document.documentElement).appendChild(el);
  }

  /* ---------- a player's own page (players and substitutes) ----------
     Shows only what the rules let this person read: their own pages (one per session they're in), the
     session ranking if they're a regular there, and the ranking of each game day they played. */
  /**
   * @param {FirestoreSDK} F
   * @param {Firestore} fs
   * @param {string} me
   * @param {() => Promise<void>} leave
   * @param {(() => void) | null} onClose null = the page replaces the app (player-only people)
   */
  function playerPage(F, fs, me, leave, onClose) {
    var old = document.querySelector('.cloudme'); if (old) old.remove();
    var el = document.createElement('div');
    el.className = 'cloudme';
    el.setAttribute('role', onClose ? 'dialog' : 'main'); el.setAttribute('aria-label', 'My games');
    /** @type {Obj[]} */
    var views = [];
    /** @type {Record<string, Obj | null>} */
    var docs = {}; // rankings/<sid>, dayRankings/<date>
    /** @type {Record<string, () => void>} */
    var subs = {};
    var pick = '', loaded = false, problem = '';

    /** @param {string} path */
    function follow(path) {
      if (subs[path]) return;
      subs[path] = F.onSnapshot(F.doc(fs, path), function (s) { docs[path] = s.exists() ? /** @type {Obj} */ (decode(s.data())) : null; draw(); },
        function () { docs[path] = null; draw(); });
    }
    var offViews = F.onSnapshot(F.query(F.collection(fs, 'playerViews'), F.where('email', '==', me)), function (q) {
      views = q.docs.map(function (d) { return /** @type {Obj} */ (decode(d.data())); })
        .sort(function (a, b) { return String(b.seasonStart || '') < String(a.seasonStart || '') ? -1 : 1; });
      views.forEach(function (v) {
        if (v.regular) follow('rankings/' + v.seasonId);
        strList(v.days).forEach(function (d) { follow('dayRankings/' + d); });
      });
      loaded = true; problem = ''; draw();
    }, function () { problem = 'Couldn’t load your games. Check the connection.'; draw(); });

    /** @param {number} p */
    function pct(p) { return String(Math.round(p * 1000) / 10); }
    /** @param {string} iso */
    function day(iso) {
      var p = iso.split('-').map(Number);
      return new Date(p[0], p[1] - 1, p[2]).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
    }
    /** @param {Obj} v */
    function drawView(v) {
      /** @type {Obj[]} */
      var games = Array.isArray(v.games) ? v.games : [];
      /** @type {Obj[]} */
      var sits = Array.isArray(v.sits) ? v.sits : [];
      var played = games.filter(function (g) { return g.f != null && g.a != null; });
      var todo = games.filter(function (g) { return g.f == null || g.a == null; });
      var me2 = String(v.short || v.name || '');
      var h = '';
      // Coming up: pairings made but not scored yet, and rounds sitting out.
      if (todo.length) {
        h += '<section class="cm-card"><h2>Coming up</h2><ul class="cm-list">' + todo.map(function (g) {
          return '<li><span class="cm-when">' + esc(day(g.date)) + ' · Round ' + esc(g.round) + '</span>' +
            '<span>With <b>' + esc(g.partner || '?') + '</b> vs ' + esc((g.opp || []).join(' & ')) + '</span></li>';
        }).join('') + sits.filter(function (s) { return todo.some(function (g) { return g.date === s.date; }); }).map(function (s) {
          return '<li><span class="cm-when">' + esc(day(s.date)) + ' · Round ' + esc(s.round) + '</span><span>Sitting out</span></li>';
        }).join('') + '</ul></section>';
      }
      // Rankings (public within the session): names only.
      if (v.regular) {
        var R = docs['rankings/' + v.seasonId];
        /** @type {Obj[]} */
        var regs = R && Array.isArray(R.regulars) ? R.regulars : [];
        h += '<section class="cm-card"><h2>Session ranking</h2>' + (regs.length ? '<ol class="cm-rank">' + regs.map(function (r) {
          return '<li class="' + (r.name === me2 ? 'me' : '') + '"><span class="cm-n">' + esc(r.rank) + '</span>' + esc(r.name) + '</li>';
        }).join('') + '</ol><p class="cm-note">Regular players, ranked by Rank% (missed game days count against them).</p>' : '<p class="cm-note">No scores yet.</p>') + '</section>';
      }
      // Each game day, like the app's day Standings: prize winner(s), regulars ranked, subs ranked on their own.
      var dayList = strList(v.days).slice().sort().reverse().filter(function (d) {
        var x = docs['dayRankings/' + d];
        return x && ((Array.isArray(x.regulars) && x.regulars.length) || (Array.isArray(x.subs) && x.subs.length));
      });
      /** @param {unknown} list */
      function rankList(list) {
        /** @type {Obj[]} */
        var rows = Array.isArray(list) ? list : [];
        return '<ol class="cm-rank">' + rows.map(function (r) {
          return '<li class="' + (r.name === me2 ? 'me' : '') + '"><span class="cm-n">' + esc(r.rank) + '</span>' + esc(r.name) + '</li>';
        }).join('') + '</ol>';
      }
      if (dayList.length) {
        h += '<section class="cm-card"><h2>Game-day rankings</h2>' + dayList.map(function (d, i) {
          var x = /** @type {Obj} */ (docs['dayRankings/' + d]);
          /** @type {Obj[]} */
          var prize = Array.isArray(x.prize) ? x.prize : [];
          return '<details' + (i === 0 ? ' open' : '') + '><summary>' + esc(day(d)) + '</summary>' +
            (prize.length ? '<p class="cm-prize">🏆 Today’s prize: ' + prize.map(function (p) { return '<b>' + esc(p.name) + '</b>' + (p.sub ? ' (sub)' : ''); }).join(', ') + '</p>' : '') +
            (Array.isArray(x.regulars) && x.regulars.length ? rankList(x.regulars) : '') +
            (Array.isArray(x.subs) && x.subs.length ? '<p class="cm-subhead">Subs · ranked on their own, not with the regulars</p>' + rankList(x.subs) : '') +
            '</details>';
        }).join('') + '<p class="cm-note">Ranked by Win%, then average margin.</p></section>';
      }
      // Private: this player's own results and numbers.
      var st = v.stats || null;
      if (st && st.g) {
        var cells = [['Games', st.g], ['W/L' + (st.t ? '/T' : ''), st.w + '/' + st.l + (st.t ? '/' + st.t : '')], ['Win%', pct(st.pct || 0)]];
        if (v.regular && st.rk != null) cells.push(['Rank%', pct(st.rk)]);
        cells.push(['+/−', (st.diff > 0 ? '+' : '') + st.diff], ['Avg margin', (st.avg > 0 ? '+' : '') + Number(st.avg || 0).toFixed(1)]);
        if (v.regular && st.miss) cells.push(['Days missed', st.miss]);
        h += '<section class="cm-card"><h2>My numbers</h2><div class="cm-stats">' + cells.map(function (c) {
          return '<div><b>' + esc(c[1]) + '</b><small>' + esc(c[0]) + '</small></div>';
        }).join('') + '</div><p class="cm-note">Only you (and the organizers) can see these.</p></section>';
      }
      if (played.length) {
        /** @type {Record<string, Obj[]>} */
        var byDay = {};
        played.forEach(function (g) { (byDay[g.date] = byDay[g.date] || []).push(g); });
        h += '<section class="cm-card"><h2>My games</h2>' + Object.keys(byDay).sort().reverse().map(function (d) {
          return '<h3>' + esc(day(d)) + '</h3><ul class="cm-list">' + byDay[d].map(function (g) {
            var res = g.f > g.a ? 'W' : g.f < g.a ? 'L' : 'T';
            return '<li><span class="cm-when">Round ' + esc(g.round) + '</span><span>With <b>' + esc(g.partner || '?') + '</b> vs ' + esc((g.opp || []).join(' & ')) +
              '</span><span class="cm-score r' + res + '">' + esc(g.f) + '–' + esc(g.a) + ' ' + res + '</span></li>';
          }).join('') + '</ul>';
        }).join('') + '</section>';
      }
      if (!h) h = '<section class="cm-card"><p>No games yet. Pairings show up here once the organizer makes them on game day.</p></section>';
      return h;
    }
    function draw() {
      var v = views.filter(function (x) { return x.seasonId + '~' + x.email === pick; })[0] || views[0];
      if (v) pick = v.seasonId + '~' + v.email;
      var head = v ? '<p class="cm-sub">' + esc(v.seasonName || 'Session') + ' · ' + (v.regular ? 'regular player' :
        'sub on ' + strList(v.days).map(day).join(', ')) + '</p>' : '';
      el.innerHTML = '<style>' +
        '.cloudme{position:fixed;inset:0;z-index:2147482990;overflow:auto;background:#EEF0F4;padding:16px 14px 40px;' + BASE_CSS + '}' +
        '.cloudme .cm-wrap{max-width:560px;margin:0 auto;display:flex;flex-direction:column;gap:12px}' +
        '.cloudme .cm-top{display:flex;justify-content:space-between;align-items:center;gap:8px}.cloudme h1{margin:0;font-size:24px}' +
        '.cloudme h2{margin:0 0 6px;font-size:19px}.cloudme h3{margin:8px 0 2px;font-size:15px;color:#5B6280}.cloudme p{margin:0;line-height:1.4}' +
        '.cloudme .cm-sub{color:#5B6280}.cloudme .cm-card{background:#fff;border-radius:18px;padding:14px 16px;box-shadow:0 10px 22px -16px rgba(28,40,80,.5)}' +
        '.cloudme ul,.cloudme ol{list-style:none;margin:0;padding:0}.cloudme .cm-list li{display:flex;flex-wrap:wrap;gap:2px 10px;align-items:baseline;padding:7px 0;border-top:1px solid #EEF0F4}' +
        '.cloudme .cm-list li:first-child{border-top:0}.cloudme .cm-when{font-size:13px;color:#5B6280;min-width:120px}' +
        '.cloudme .cm-score{margin-left:auto;font-weight:700}.cloudme .rW{color:#1C5A40}.cloudme .rL{color:#A3302A}' +
        '.cloudme .cm-rank li{display:flex;gap:10px;align-items:center;padding:6px 8px;border-radius:10px}.cloudme .cm-rank li.me{font-weight:800;outline:2px solid #22408E}' +
        '.cloudme .cm-subhead{margin:8px 0 2px;padding:6px 8px;border-radius:10px;background:#F4F6FA;font-size:13px;font-weight:700;color:#5B6280}' +
        '.cloudme .cm-prize{margin:4px 0 6px;padding:8px 10px;border-radius:12px;background:#FCEFF4;border:1px solid #E7A9C2}' +
        '.cloudme .cm-n{min-width:24px;text-align:right;color:#5B6280;font-variant-numeric:tabular-nums}' +
        '.cloudme .cm-stats{display:grid;grid-template-columns:repeat(auto-fill,minmax(96px,1fr));gap:8px}.cloudme .cm-stats div{background:#F4F6FA;border-radius:12px;padding:8px;display:flex;flex-direction:column}' +
        '.cloudme .cm-stats b{font-size:20px}.cloudme small,.cloudme .cm-note{font-size:13px;color:#5B6280}.cloudme .cm-note{margin-top:6px}' +
        '.cloudme details{border-top:1px solid #EEF0F4;padding:6px 0}.cloudme summary{cursor:pointer;font-weight:700;padding:4px 0}' +
        '.cloudme select{font:inherit;font-size:16px;border:1px solid #C9CEDB;border-radius:10px;padding:8px 10px;background:#fff;color:inherit;width:100%}' +
        '.cloudme button{font:inherit;font-weight:700;border:0;border-radius:999px;min-height:42px;padding:8px 14px;cursor:pointer;background:#EEF1F6;color:#22408E}' +
        '</style><div class="cm-wrap"><div class="cm-top"><h1>' + esc(v ? 'Hi, ' + String(v.name || '').split(' ')[0] : 'My games') + '</h1>' +
        '<button type="button" data-cm="' + (onClose ? 'close' : 'out') + '">' + (onClose ? 'Close' : 'Sign out') + '</button></div>' + head +
        (views.length > 1 ? '<select data-cm-pick aria-label="Session">' + views.map(function (x) {
          var k = x.seasonId + '~' + x.email;
          return '<option value="' + esc(k) + '"' + (k === pick ? ' selected' : '') + '>' + esc((x.seasonName || 'Session') + (x.regular ? '' : ' (sub)')) + '</option>';
        }).join('') + '</select>' : '') +
        (problem ? '<p class="cm-sub" role="status">' + esc(problem) + '</p>' : '') +
        (!loaded ? '<p class="cm-sub">Loading…</p>' : v ? drawView(v) : '<section class="cm-card"><p>You’re not on a player list right now.</p></section>') +
        '<p class="cm-note">Signed in as ' + esc(me) + '.</p></div>';
    }
    el.addEventListener('click', function (ev) {
      var t = ev.target;
      if (!(t instanceof Element)) return;
      var b = t.closest('[data-cm]');
      if (!b) return;
      if (b.getAttribute('data-cm') === 'out') { leave(); return; }
      offViews(); Object.keys(subs).forEach(function (k) { subs[k](); });
      el.remove();
      if (onClose) onClose();
    });
    el.addEventListener('change', function (ev) {
      var t = ev.target;
      if (t instanceof HTMLSelectElement && t.hasAttribute('data-cm-pick')) { pick = t.value; draw(); }
    });
    draw();
    (document.body || document.documentElement).appendChild(el);
  }

  /* ---------- "Manage who has access" (owners) ---------- */
  /**
   * @param {ReturnType<typeof makeAccess>} acc
   * @param {string} me
   * @param {() => { id: string, name: string, startDate: string }[]} seasonList
   */
  function accessPanel(acc, me, seasonList) {
    var old = document.querySelector('.cloudpanel'); if (old) old.remove();
    var el = document.createElement('div');
    el.className = 'cloudpanel';
    el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', 'Who can open the league');
    /** @type {AccessEntry[]} */
    var people = [];
    var msg = '', err = false, busy = false, confirmRemove = '', loaded = false;
    var seasons = seasonList().slice().sort(function (a, b) { return a.startDate < b.startDate ? 1 : -1; });
    /** @param {string} id */
    function sName(id) { var s = seasons.filter(function (x) { return x.id === id; })[0]; return s ? s.name : 'a deleted session'; }

    /** @param {AccessEntry} p */
    function summary(p) {
      var bits = [];
      if (p.owner) bits.push('Owner: everything, and this list');
      if (p.editor.length) bits.push('Runs ' + p.editor.map(sName).join(', '));
      if (p.spectator.length) bits.push('Watches ' + p.spectator.map(sName).join(', '));
      if (!bits.length) bits.push(p.legacy ? 'Old “' + p.legacy + '” access: pick sessions below, or it gives nothing' : 'No access yet: pick sessions below');
      return bits.join(' · ');
    }
    /** @param {AccessEntry} p @param {'editor' | 'spectator'} kind */
    function chips(p, kind) {
      return '<div class="cp-chips" role="group" aria-label="' + (kind === 'editor' ? 'Runs' : 'Watches') + ' sessions for ' + esc(p.email) + '">' +
        '<span class="cp-k">' + (kind === 'editor' ? 'Runs (editor)' : 'Watches (spectator)') + '</span>' +
        seasons.map(function (s) {
          var on = p[kind].indexOf(s.id) >= 0;
          return '<button type="button" class="cp-chip" aria-pressed="' + on + '" data-cp-toggle="' + esc(p.email) + '|' + kind + '|' + esc(s.id) + '"' + (busy ? ' disabled' : '') + '>' + esc(s.name) + '</button>';
        }).join('') + '</div>';
    }
    function draw() {
      var rows = people.map(function (p) {
        var self = p.email === me;
        return '<li class="cp-row"><div class="cp-who"><b>' + esc(p.email) + '</b>' + (self ? ' <span class="cp-you">you</span>' : '') +
          '<small>' + esc(summary(p)) + '</small></div>' +
          (self ? '' : '<label class="cp-own"><input type="checkbox" data-cp-owner="' + esc(p.email) + '"' + (p.owner ? ' checked' : '') + (busy ? ' disabled' : '') + '> Owner</label>' +
            (p.owner ? '' : chips(p, 'editor') + chips(p, 'spectator')) +
            '<button type="button" class="cp-rm' + (confirmRemove === p.email ? ' sure' : '') + '" data-cp-rm="' + esc(p.email) + '"' + (busy ? ' disabled' : '') + '>' +
            (confirmRemove === p.email ? 'Tap again to remove' : 'Remove') + '</button>') + '</li>';
      }).join('');
      el.innerHTML = '<style>' +
        '.cloudpanel{position:fixed;inset:0;z-index:2147483001;display:flex;align-items:flex-start;justify-content:center;padding:16px;overflow:auto;background:rgba(28,36,64,.45);' + BASE_CSS + '}' +
        '.cloudpanel .cp-card{background:#fff;border-radius:22px;padding:20px;max-width:560px;width:100%;margin:auto 0;display:flex;flex-direction:column;gap:12px;box-shadow:0 16px 28px -14px rgba(28,40,80,.5)}' +
        '.cloudpanel h2{margin:0;font-size:22px}.cloudpanel p{margin:0;line-height:1.4}.cloudpanel ul{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}' +
        '.cloudpanel .cp-row{display:flex;flex-direction:column;gap:8px;border:1px solid #E3E6EE;border-radius:14px;padding:10px 12px}' +
        '.cloudpanel .cp-who{display:flex;flex-direction:column;min-width:0;word-break:break-all}.cloudpanel small,.cloudpanel .cp-note{color:#5B6280;font-size:14px}.cloudpanel .cp-you{font-size:12px;background:#EEF1F6;border-radius:999px;padding:1px 8px;margin-left:4px;align-self:flex-start}' +
        '.cloudpanel .cp-chips{display:flex;flex-wrap:wrap;gap:6px;align-items:center}.cloudpanel .cp-k{font-size:13px;font-weight:700;min-width:140px}' +
        '.cloudpanel .cp-chip{background:#F4F6FA;color:#1C2440;font-weight:600;min-height:36px}.cloudpanel .cp-chip[aria-pressed=true]{background:#22408E;color:#fff}' +
        '.cloudpanel .cp-own{display:flex;gap:6px;align-items:center;font-weight:700}.cloudpanel .cp-own input{width:20px;height:20px}' +
        '.cloudpanel input[type=email]{font:inherit;font-size:16px;border:1px solid #C9CEDB;border-radius:10px;padding:8px 10px;min-height:42px;background:#fff;color:inherit;flex:1 1 220px}' +
        '.cloudpanel button{font:inherit;font-weight:700;border:0;border-radius:999px;min-height:42px;padding:8px 14px;cursor:pointer}' +
        '.cloudpanel .cp-rm{background:#FCEDEC;color:#A3302A;align-self:flex-start}.cloudpanel .cp-rm.sure{background:#A3302A;color:#fff}' +
        '.cloudpanel .cp-pri{background:#22408E;color:#fff}.cloudpanel .cp-sec{background:#EEF1F6;color:#22408E}.cloudpanel button:disabled{opacity:.6}' +
        '.cloudpanel form{display:flex;flex-wrap:wrap;gap:8px}' +
        '.cloudpanel .cp-msg{font-weight:600;color:#1C5A40}.cloudpanel .cp-msg.err{color:#A3302A}' +
        '</style><div class="cp-card"><h2>Who can open the league</h2>' +
        '<p>People sign in with their Google account. <b>Owners</b> see and change everything. <b>Editors</b> run the sessions you pick. ' +
        '<b>Spectators</b> watch the sessions you pick. One person can have several.</p>' +
        '<p class="cp-note">Players and subs don’t go on this list: anyone whose email is on a session’s players (Setup › Players) gets their own page automatically, ' +
        'with their games, their numbers and the ranking (names only).</p>' +
        (!loaded ? '<p>Loading…</p>' : '<ul>' + rows + '</ul>') +
        '<form data-cp-add><input type="email" name="email" inputmode="email" autocomplete="off" placeholder="name@gmail.com" aria-label="Google email to add"' + (busy ? ' disabled' : '') + '>' +
        '<button type="submit" class="cp-pri"' + (busy ? ' disabled' : '') + '>Add person</button></form>' +
        (msg ? '<p class="cp-msg' + (err ? ' err' : '') + '" role="status">' + esc(msg) + '</p>' : '') +
        '<button type="button" class="cp-sec" data-cp-close>Done</button></div>';
    }
    /** @param {() => Promise<unknown>} job @param {string} done */
    async function run(job, done) {
      busy = true; msg = 'Saving…'; err = false; draw();
      try { await job(); people = await acc.list(); msg = done; }
      catch (e) { msg = codeOf(e) === 'permission-denied' ? 'Not allowed. Only owners can change this list.' : 'Not saved. Check the connection and try again.'; err = true; }
      busy = false; confirmRemove = ''; draw();
    }
    /** @param {string} who */
    function entry(who) { return people.filter(function (p) { return p.email === who; })[0]; }

    el.addEventListener('click', function (ev) {
      var t = ev.target;
      if (!(t instanceof Element)) return;
      if (t.closest('[data-cp-close]') || t === el) { el.remove(); return; }
      if (busy) return;
      var rm = t.closest('[data-cp-rm]');
      if (rm) {
        var who = rm.getAttribute('data-cp-rm') || '';
        if (confirmRemove !== who) { confirmRemove = who; draw(); return; }
        run(function () { return acc.remove(who); }, who + ' removed.');
        return;
      }
      var tg = t.closest('[data-cp-toggle]');
      if (tg) {
        var bits = (tg.getAttribute('data-cp-toggle') || '').split('|');
        /** @type {'editor' | 'spectator'} */
        var kind = bits[1] === 'editor' ? 'editor' : 'spectator';
        var p = entry(bits[0]), sid = bits[2];
        if (!p) return;
        /** @type {string[]} */
        var cur = p[kind];
        var list = cur.indexOf(sid) >= 0 ? cur.filter(function (x) { return x !== sid; }) : cur.concat([sid]);
        var r = { owner: p.owner, editor: kind === 'editor' ? list : p.editor, spectator: kind === 'spectator' ? list : p.spectator };
        var on = list.indexOf(sid) >= 0;
        run(function () { return acc.set(p.email, r); }, p.email + (on ? (kind === 'editor' ? ' now runs ' : ' now watches ') : (kind === 'editor' ? ' no longer runs ' : ' no longer watches ')) + sName(sid) + '.');
      }
    });
    el.addEventListener('change', function (ev) {
      var t = ev.target;
      if (!(t instanceof HTMLInputElement) || !t.hasAttribute('data-cp-owner') || busy) return;
      var p = entry(t.getAttribute('data-cp-owner') || '');
      if (!p) return;
      var own = t.checked;
      run(function () { return acc.set(p.email, { owner: own, editor: p.editor, spectator: p.spectator }); }, p.email + (own ? ' is now an owner.' : ' is no longer an owner.'));
    });
    el.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var f = ev.target;
      if (!(f instanceof HTMLFormElement) || busy) return;
      var em = f.elements.namedItem('email');
      var who = em instanceof HTMLInputElement ? em.value.trim().toLowerCase() : '';
      if (!EMAIL_RE.test(who)) { msg = 'Type the person’s full Google email, like name@gmail.com.'; err = true; draw(); return; }
      if (who === me) { msg = 'That’s you. You can’t change your own access.'; err = true; draw(); return; }
      if (entry(who)) { msg = who + ' is already on the list: pick their sessions below.'; err = false; draw(); return; }
      run(function () { return acc.set(who, { owner: false, editor: [], spectator: [] }); }, 'Added ' + who + '. Now pick what they run or watch.');
    });

    draw();
    (document.body || document.documentElement).appendChild(el);
    acc.list().then(function (p) { people = p; loaded = true; draw(); }, function () { msg = 'Couldn’t load the list. Check the connection.'; err = true; draw(); });
  }
})();

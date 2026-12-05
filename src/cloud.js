/* cloud.js: shared, synced storage for the app through Firebase (Firestore + Google sign-in).

   The app was first written to run inside Claude, where `window.claude.use('db')` hands it a shared
   database and `window.claude.use('user')` says whether this person may change things. This file
   supplies those same two things on a normal website, backed by Cloud Firestore, so the app's own
   sync code (live updates, view-only mode, retry on a bad connection) runs unchanged.

   It only switches on where `firebase-config.js` set `window.FIREBASE_CONFIG` AND the page is served
   from Firebase Hosting (*.web.app / *.firebaseapp.com), a host listed in `hosts`, or this computer
   (localhost, for testing against the Firebase emulators). Anywhere else the app keeps saving on the
   phone as before.

   Who may see or change the league is decided by Firestore security rules (firestore.rules), which
   Google enforces on its servers; this file only shows the matching screens. Edit `src/cloud.js`,
   then run `python src/build_site.py`, which copies it to the site root.

   Plain JavaScript, type-checked by TypeScript through the JSDoc comments: `npm run typecheck` in tests/. */
// @ts-check

/** @typedef {typeof import('https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js')} FirestoreSDK */
/** @typedef {import('https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js').Firestore} Firestore */
/** @typedef {import('https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js').DocumentData} DocumentData */
/** @typedef {import('https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js').SnapshotMetadata} SnapshotMetadata */
/** @typedef {PickleballFirebaseConfig & { web: NonNullable<PickleballFirebaseConfig['web']> }} LiveConfig */
/** @typedef {'owner' | 'editor' | 'viewer'} Role */
/** @typedef {{ email: string, role: Role | '', addedBy: string }} AccessEntry */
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

  /* ---------- start-up: sign in, check the access list, hand the app its database ---------- */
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
      // redirect sign-in silently loses its result across sites (tested 2026-12-05). This is the same trap
      // authDomain = location.host avoids on Firebase Hosting.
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

    // The access list: one record per person, access/<email> = { role: 'owner' | 'editor' | 'viewer' }.
    // The rules let each signed-in person read their own record, so a missing record means "not invited".
    /** @type {Role | null} */
    var role = null;
    try {
      var snap = await F.getDoc(F.doc(fs, 'access', email));
      role = asRole(snap.exists() ? snap.data().role : '') || null;
    } catch (e) {
      if (codeOf(e) !== 'permission-denied') { gate('error', { email: email, error: e, leave: leave }); return never(); }
    }
    if (!role) { gate('denied', { email: email, leave: leave }); return never(); }
    var myRole = role;

    return {
      db: makeDb(F, fs),
      user: {
        email: email,
        name: user.displayName || email,
        role: myRole,
        /** @param {string} what */
        can: function (what) { return Promise.resolve(what === 'data.write' ? myRole !== 'viewer' : true); },
        signOut: leave,
        /** Owners only: the "Manage who has access" panel. */
        manageAccess: myRole === 'owner' ? function () { accessPanel(makeAccess(F, fs, email), email); } : undefined
      }
    };
  }
  /** @param {unknown} r @returns {Role | ''} */
  function asRole(r) { return r === 'owner' || r === 'editor' || r === 'viewer' ? r : ''; }

  /* ---------- the access list (owners only; firestore.rules enforces it) ---------- */
  /**
   * @param {FirestoreSDK} F
   * @param {Firestore} fs
   * @param {string} me the signed-in owner's email
   */
  function makeAccess(F, fs, me) {
    return {
      /** @returns {Promise<AccessEntry[]>} everyone, owners first, then by email */
      list: async function () {
        var q = await F.getDocs(F.collection(fs, 'access'));
        /** @type {Record<string, number>} */
        var rank = { owner: 0, editor: 1, viewer: 2, '': 3 };
        return q.docs.map(function (d) {
          var x = d.data();
          return { email: d.id, role: asRole(x.role), addedBy: String(x.addedBy || '') };
        }).sort(function (a, b) { return (rank[a.role] - rank[b.role]) || (a.email < b.email ? -1 : 1); });
      },
      /** @param {string} who @param {Role} role */
      set: function (who, role) { return F.setDoc(F.doc(fs, 'access', who), { role: role, addedBy: me }); },
      /** @param {string} who */
      remove: function (who) { return F.deleteDoc(F.doc(fs, 'access', who)); }
    };
  }

  /** The app keeps waiting behind the message screen. @returns {Promise<never>} */
  function never() { return new Promise(function () {}); }

  /* ---------- the database, shaped the way the app already uses it ---------- */
  /**
   * @param {FirestoreSDK} F
   * @param {Firestore} fs
   */
  function makeDb(F, fs) {
    return {
      /** @param {string} path a record such as 'league/config' or 'sessions/2026-12-09' */
      doc: function (path) {
        var ref = F.doc(fs, path);
        return {
          /** @param {unknown} data */
          set: function (data) { return F.setDoc(ref, encode(data)).catch(rethrow); },
          delete: function () { return F.deleteDoc(ref).catch(rethrow); },
          /**
           * includeMetadataChanges: the app waits for a snapshot that is "not from cache" before it says
           * Saved; without this, Firestore stays silent when the server agrees with the cached copy.
           * @param {(snap: { id: string, exists: boolean, data: () => DocumentData | undefined, metadata: SnapshotMetadata }) => void} next
           * @param {(e: CodedError) => void} [fail]
           */
          onSnapshot: function (next, fail) {
            return F.onSnapshot(ref, { includeMetadataChanges: true }, function (s) {
              next({ id: s.id, exists: s.exists(), data: function () { return decode(s.data()); }, metadata: s.metadata });
            }, function (e) { if (fail) fail(mapError(e)); });
          }
        };
      },
      /** @param {string} path a collection such as 'sessions' */
      collection: function (path) {
        var ref = F.collection(fs, path);
        return {
          /**
           * @param {(q: { metadata: SnapshotMetadata, docChanges: () => { type: string, doc: { id: string, data: () => DocumentData | undefined } }[] }) => void} next
           * @param {(e: CodedError) => void} [fail]
           */
          onSnapshot: function (next, fail) {
            return F.onSnapshot(ref, { includeMetadataChanges: true }, function (q) {
              next({
                metadata: q.metadata,
                docChanges: function () {
                  return q.docChanges().map(function (c) {
                    return { type: c.type, doc: { id: c.doc.id, data: function () { return decode(c.doc.data()); } } };
                  });
                }
              });
            }, function (e) { if (fail) fail(mapError(e)); });
          }
        };
      }
    };
  }

  /* Firestore stores lists and maps, but not a list directly inside a list. The saved rounds don't have
     one today; if a later change adds one, the record is stored as JSON text instead of failing to save. */
  /**
   * @param {unknown} data
   * @returns {DocumentData}
   */
  function encode(data) {
    /** @type {DocumentData} */
    var plain = JSON.parse(JSON.stringify(data)); // same result the phone-only save gives (drops undefined, functions)
    return hasListInList(plain, false) ? { __json: JSON.stringify(plain) } : plain;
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
      body = '<p>You’re signed in as <b>' + esc(o.email) + '</b>, but this league is private and that address isn’t on its list.</p>' +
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
      '.cloudgate{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:20px;background:#EEF0F4;font-family:Outfit,Arial,Helvetica,sans-serif;color:#1C2440}' +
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

  /* ---------- "Manage who has access" (owners) ---------- */
  var ROLE_TEXT = { owner: 'Owner: edits and manages access', editor: 'Editor: can change the league', viewer: 'Viewer: can look' };
  var EMAIL_RE = /^[^@\/\s]+@[^@\/\s]+\.[^@\/\s]+$/; // same shape firestore.rules requires
  /** @param {string} selected */
  function roleOptions(selected) {
    return ['owner', 'editor', 'viewer'].map(function (r) {
      return '<option value="' + r + '"' + (r === selected ? ' selected' : '') + '>' + r.charAt(0).toUpperCase() + r.slice(1) + '</option>';
    }).join('');
  }
  /**
   * @param {ReturnType<typeof makeAccess>} acc
   * @param {string} me
   */
  function accessPanel(acc, me) {
    var old = document.querySelector('.cloudpanel'); if (old) old.remove();
    var el = document.createElement('div');
    el.className = 'cloudpanel';
    el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', 'Who can open the league');
    /** @type {AccessEntry[]} */
    var people = [];
    var msg = '', err = false, busy = false, confirmRemove = '';

    function draw() {
      var rows = people.map(function (p) {
        var self = p.email === me;
        return '<li class="cp-row"><div class="cp-who"><b>' + esc(p.email) + '</b>' + (self ? ' <span class="cp-you">you</span>' : '') +
          '<small>' + esc(p.role ? ROLE_TEXT[p.role] : 'Unknown role') + '</small></div>' +
          (self ? '' : '<div class="cp-act"><select data-cp-role="' + esc(p.email) + '" aria-label="Role for ' + esc(p.email) + '"' + (busy ? ' disabled' : '') + '>' + roleOptions(p.role) + '</select>' +
            '<button type="button" class="cp-rm' + (confirmRemove === p.email ? ' sure' : '') + '" data-cp-rm="' + esc(p.email) + '"' + (busy ? ' disabled' : '') + '>' +
            (confirmRemove === p.email ? 'Tap again to remove' : 'Remove') + '</button></div>') + '</li>';
      }).join('');
      el.innerHTML = '<style>' +
        '.cloudpanel{position:fixed;inset:0;z-index:2147483001;display:flex;align-items:flex-start;justify-content:center;padding:16px;overflow:auto;background:rgba(28,36,64,.45);font-family:Outfit,Arial,Helvetica,sans-serif;color:#1C2440}' +
        '.cloudpanel .cp-card{background:#fff;border-radius:22px;padding:20px;max-width:520px;width:100%;margin:auto 0;display:flex;flex-direction:column;gap:12px;box-shadow:0 16px 28px -14px rgba(28,40,80,.5)}' +
        '.cloudpanel h2{margin:0;font-size:22px}.cloudpanel p{margin:0;line-height:1.4}.cloudpanel ul{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}' +
        '.cloudpanel .cp-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;border:1px solid #E3E6EE;border-radius:14px;padding:10px 12px}' +
        '.cloudpanel .cp-who{display:flex;flex-direction:column;min-width:0;word-break:break-all}.cloudpanel small{color:#5B6280}.cloudpanel .cp-you{font-size:12px;background:#EEF1F6;border-radius:999px;padding:1px 8px;margin-left:4px;align-self:flex-start}' +
        '.cloudpanel .cp-act{display:flex;gap:6px;align-items:center}' +
        '.cloudpanel select,.cloudpanel input{font:inherit;font-size:16px;border:1px solid #C9CEDB;border-radius:10px;padding:8px 10px;min-height:42px;background:#fff;color:inherit}' +
        '.cloudpanel button{font:inherit;font-weight:700;border:0;border-radius:999px;min-height:42px;padding:8px 14px;cursor:pointer}' +
        '.cloudpanel .cp-rm{background:#FCEDEC;color:#A3302A}.cloudpanel .cp-rm.sure{background:#A3302A;color:#fff}' +
        '.cloudpanel .cp-pri{background:#22408E;color:#fff}.cloudpanel .cp-sec{background:#EEF1F6;color:#22408E}.cloudpanel button:disabled{opacity:.6}' +
        '.cloudpanel form{display:flex;flex-wrap:wrap;gap:8px}.cloudpanel form input{flex:1 1 220px}' +
        '.cloudpanel .cp-msg{font-weight:600;color:#1C5A40}.cloudpanel .cp-msg.err{color:#A3302A}' +
        '</style><div class="cp-card"><h2>Who can open the league</h2>' +
        '<p>People sign in with their Google account. Owners can change this list; you can’t change your own role.</p>' +
        (people.length ? '<ul>' + rows + '</ul>' : '<p>Loading…</p>') +
        '<form data-cp-add><input type="email" name="email" inputmode="email" autocomplete="off" placeholder="name@gmail.com" aria-label="Google email to add"' + (busy ? ' disabled' : '') + '>' +
        '<select name="role" aria-label="Role for the new person"' + (busy ? ' disabled' : '') + '>' + roleOptions('viewer') + '</select>' +
        '<button type="submit" class="cp-pri"' + (busy ? ' disabled' : '') + '>Add</button></form>' +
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

    el.addEventListener('click', function (ev) {
      var t = ev.target;
      if (!(t instanceof Element)) return;
      if (t.closest('[data-cp-close]') || t === el) { el.remove(); return; }
      var rm = t.closest('[data-cp-rm]');
      if (rm instanceof HTMLButtonElement && !busy) {
        var who = rm.getAttribute('data-cp-rm') || '';
        if (confirmRemove !== who) { confirmRemove = who; draw(); return; }
        run(function () { return acc.remove(who); }, who + ' removed.');
      }
    });
    el.addEventListener('change', function (ev) {
      var t = ev.target;
      if (!(t instanceof HTMLSelectElement) || !t.hasAttribute('data-cp-role') || busy) return;
      var who = t.getAttribute('data-cp-role') || '', r = asRole(t.value);
      if (!r) return;
      /** @type {Role} */
      var nr = r;
      run(function () { return acc.set(who, nr); }, who + ' is now ' + (nr === 'owner' ? 'an owner' : 'a ' + nr) + '.');
    });
    el.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var f = ev.target;
      if (!(f instanceof HTMLFormElement) || busy) return;
      var em = f.elements.namedItem('email'), sel = f.elements.namedItem('role');
      var who = em instanceof HTMLInputElement ? em.value.trim().toLowerCase() : '';
      var r = sel instanceof HTMLSelectElement ? asRole(sel.value) : '';
      if (!EMAIL_RE.test(who)) { msg = 'Type the person’s full Google email, like name@gmail.com.'; err = true; draw(); return; }
      if (who === me) { msg = 'That’s you. You can’t change your own role.'; err = true; draw(); return; }
      if (!r) return;
      /** @type {Role} */
      var nr = r;
      var existed = people.some(function (p) { return p.email === who; });
      run(function () { return acc.set(who, nr); }, (existed ? who + ' is now ' : 'Added ' + who + ' as ') + (nr === 'owner' ? 'an owner' : 'a ' + nr) + '.');
    });

    draw();
    (document.body || document.documentElement).appendChild(el);
    acc.list().then(function (p) { people = p; draw(); }, function () { msg = 'Couldn’t load the list. Check the connection.'; err = true; draw(); });
  }
})();

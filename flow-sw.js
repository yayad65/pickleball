/* Keeps the last good copy of the new interface on the phone, so it opens with no signal.
   The internet always comes first; the saved copy is only used when the internet doesn't answer. */
const C='flow-1', PAGE='flow.html', EXTRA=['flow.webmanifest','flow-touch-icon.png','flow-icon-512.png'],
  LIBS=['https://cdn.jsdelivr.net/npm/jspdf@2.5.1/dist/jspdf.umd.min.js','https://cdn.jsdelivr.net/npm/jspdf-autotable@3.8.4/dist/jspdf.plugin.autotable.min.js','https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js'];
const KEEP=/^https:\/\/(fonts\.googleapis\.com|fonts\.gstatic\.com|cdn\.jsdelivr\.net)\//;
const savePage=r=>r&&r.ok&&/html/.test(r.headers.get('content-type')||'')?caches.open(C).then(c=>c.put(PAGE,r)):null;
self.addEventListener('install',e=>{ self.skipWaiting(); e.waitUntil(fetch(PAGE,{cache:'no-cache'}).then(savePage).then(()=>caches.open(C)).then(c=>Promise.all(EXTRA.map(u=>c.add(u).catch(()=>{})).concat(LIBS.map(u=>fetch(u,{mode:'cors'}).then(r=>r.ok?c.put(u,r):0).catch(()=>{})))))); });
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x.startsWith('flow-')&&x!==C).map(x=>caches.delete(x)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{ const q=e.request, u=new URL(q.url); if(q.method!=='GET') return;
  if(q.mode==='navigate'){
    const net=fetch(q.url,{cache:'no-cache',credentials:'same-origin'}).then(r=>{ if(!r.ok) throw 0; const copy=r.clone(); e.waitUntil(Promise.resolve(savePage(copy)).catch(()=>{})); return r; });
    const saved=()=>caches.match(PAGE,{ignoreSearch:true});
    e.respondWith(new Promise((ok,no)=>{ const t=setTimeout(()=>saved().then(r=>r&&ok(r)),4000);
      net.then(r=>{ clearTimeout(t); ok(r); },()=>{ clearTimeout(t); saved().then(r=>r?ok(r):no(new TypeError('offline')),no); }); }));
    e.waitUntil(net.catch(()=>{})); return; }
  if(u.search.includes('check=')) return;   /* the app asking for the newest version */
  if(KEEP.test(q.url)||(u.origin===location.origin&&/flow[-.]/.test(u.pathname)))
    e.respondWith(caches.match(q.url).then(hit=>{ const net=fetch(q).then(r=>{ if(r&&(r.ok||r.type==='opaque')){ const c2=r.clone(); caches.open(C).then(c=>c.put(q.url,c2)).catch(()=>{}); } return r; }); if(hit){ net.catch(()=>{}); return hit; } return net; }));
});

/* ============================================================
   أقرباذين — مزامنة السحابة (arq-sync.js)
   ------------------------------------------------------------
   بيشتغل مع برنامج الصيدلية من غير ما يلمس كوده:
   - بيلفّ دالة save() ويسجّل كل صف اتغير في طابور محلي.
   - البرنامج بيفضل شغال أوفلاين ١٠٠٪. الطابور بيتفضّى لما النت يرجع.
   - السيرفر (Supabase) بيحسم التعارض: الأحدث (updated_at) بيكسب،
     والخسران بيتسجل في arq.conflicts.
   - أول مرة على جهاز جديد: بتنزل نسخة السحابة كلها، ومفيش دفع
     لأي بيانات محلية قديمة/تجريبية لو السحابة فيها بيانات.
   ============================================================ */
(function () {
  'use strict';

  var CFG = window.__ARQ_SYNC || {};
  if (!CFG.url || !CFG.anonKey) { return; }

  // ---- جسر الوصول للبرنامج ----
  // hook: البرنامج بيبعت window.__ARQ = {db:fn, save:fn, render:fn}
  // global: db/save على window (لو البرنامج مش ملفوف)
  // ls: مفيش وصول للذاكرة — بنقرأ ونكتب localStorage (pharmacy.db.v2)
  var MODE = 'ls', D = null;
  var APP = { save: null, render: null, key: 'pharmacy.db.v2' };

  function attach() {
    try {
      if (window.__ARQ && typeof window.__ARQ.db === 'function') {
        D = window.__ARQ.db();
        if (D) { MODE = 'hook'; APP.save = window.__ARQ.save || null; APP.render = window.__ARQ.render || null; return true; }
      }
      if (window.db && typeof window.save === 'function') {
        D = window.db; MODE = 'global'; APP.save = window.save; APP.render = window.render || null; return true;
      }
    } catch (e) {}
    var raw = null;
    try { raw = localStorage.getItem(APP.key); } catch (e) {}
    if (!raw) { return false; }
    try { D = JSON.parse(raw); } catch (e) { return false; }
    MODE = 'ls'; return !!D;
  }

  function saveApp() {
    try {
      if (MODE === 'ls') { localStorage.setItem(APP.key, JSON.stringify(D)); S.rawSeen = localStorage.getItem(APP.key); }
      else if (typeof APP.save === 'function') { APP.save(); }
    } catch (e) {}
  }
  function renderApp() { try { if (typeof APP.render === 'function') { APP.render(); } } catch (e) {} }

  var K = {
    auth: 'arq.sync.auth.v1',
    state: 'arq.sync.state.v1',
    outbox: 'arq.sync.outbox.v1',
    tombs: 'arq.sync.tombs.v1',
    log: 'arq.sync.log.v1'
  };

  // الجداول اللي بتتزامن: مفتاح الجدول في السيرفر -> مكانه في البرنامج
  var MAP = [
    { t: 'items',      get: function () { return D.items; },      set: function (a) { D.items = a; } },
    { t: 'batches',    get: function () { return D.batches; },    set: function (a) { D.batches = a; } },
    { t: 'suppliers',  get: function () { return D.suppliers; },  set: function (a) { D.suppliers = a; } },
    { t: 'customers',  get: function () { return D.customers; },  set: function (a) { D.customers = a; } },
    { t: 'sales',      get: function () { return D.sales; },      set: function (a) { D.sales = a; } },
    { t: 'purchases',  get: function () { return D.purchases; },  set: function (a) { D.purchases = a; } },
    { t: 'returns',    get: function () { return D.returns || (D.returns = []); }, set: function (a) { D.returns = a; } },
    { t: 'payments',   get: function () { return D.payments; },   set: function (a) { D.payments = a; } },
    { t: 'cash_moves', get: function () { return D.cash; },       set: function (a) { D.cash = a; } },
    { t: 'adjusts',    get: function () { return D.adjusts || (D.adjusts = []); }, set: function (a) { D.adjusts = a; } }
  ];
  var BY_TABLE = {};
  MAP.forEach(function (m) { BY_TABLE[m.t] = m; });

  var S = {
    busy: false,
    online: (typeof navigator === 'undefined') ? true : navigator.onLine !== false,
    applying: false,
    timer: null,
    lastStamp: 0,
    snap: {},       // t -> { id: json }
    prev: {},       // t -> { id: row }
    status: 'idle'
  };

  /* ---------------- تخزين محلي ---------------- */
  function rd(k, dflt) { try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : dflt; } catch (e) { return dflt; } }
  function wr(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }

  var auth = rd(K.auth, null);        // {access_token, refresh_token, expires_at, email}
  var state = rd(K.state, {});        // {pharmacy:{id,name,role,invite_code}, device, cursor, lastSync, lastError}
  var outbox = rd(K.outbox, {});      // "t|id" -> {t,id,u,d,data}
  var tombs = rd(K.tombs, {});        // id -> true
  var log = rd(K.log, []);            // آخر الأحداث (تعارضات وأخطاء)

  function note(kind, msg) {
    log.push({ at: new Date().toISOString(), kind: kind, msg: String(msg).slice(0, 300) });
    if (log.length > 200) log = log.slice(-120);
    wr(K.log, log);
  }

  // ---------------- عرض الرسائل على الشاشة ----------------
  // أي خطأ في الدخول لازم يبان قدام المستخدم، مش يتبلّع.
  function whenBody(fn) {
    if (document.body) { fn(); return; }
    document.addEventListener('DOMContentLoaded', function () { try { fn(); } catch (e) {} });
  }

  function banner(msg, kind) {
    whenBody(function () {
      try {
        var id = 'arqSyncBanner';
        var el = document.getElementById(id);
        if (!el) {
          el = document.createElement('div');
          el.id = id;
          el.style.cssText = 'position:fixed;left:8px;right:8px;top:8px;z-index:100001;background:#fdecea;color:#a11712;' +
            'border:1px solid #f5c2bd;border-radius:12px;padding:10px 12px;font:600 13px/1.5 system-ui,sans-serif;' +
            'direction:rtl;text-align:right;box-shadow:0 4px 16px rgba(0,0,0,.2);max-height:55%;overflow:auto';
          var x = document.createElement('button');
          x.type = 'button';
          x.textContent = '×';
          x.setAttribute('aria-label', 'إغلاق');
          x.style.cssText = 'float:left;border:0;background:transparent;font-size:22px;line-height:1;color:inherit;cursor:pointer';
          x.onclick = function () { try { el.remove(); } catch (e) {} };
          el.appendChild(x);
          var tx = document.createElement('div');
          tx.id = id + 'Txt';
          el.appendChild(tx);
          document.body.appendChild(el);
        }
        var t = document.getElementById(id + 'Txt');
        if (t) { t.textContent = String(msg); }
        if (kind === 'ok') {
          el.style.background = '#e6f4ea'; el.style.color = '#12602b'; el.style.borderColor = '#b7e1c3';
          setTimeout(function () { try { if (el && el.parentNode) { el.remove(); } } catch (e) {} }, 6000);
        } else {
          el.style.background = '#fdecea'; el.style.color = '#a11712'; el.style.borderColor = '#f5c2bd';
        }
      } catch (e) {}
    });
  }

  function showAuth(msg, kind) {
    note('auth', msg);
    if (kind === 'ok') { state.lastAuthError = ''; } else { state.lastAuthError = String(msg).slice(0, 300); }
    saveState();
    banner(msg, kind);
    try { paint(); } catch (e) {}
  }
  function saveState() { wr(K.state, state); }
  function saveAuth() { wr(K.auth, auth); }
  function saveOutbox() { wr(K.outbox, outbox); }
  function saveTombs() { wr(K.tombs, tombs); }

  function deviceId() {
    if (!state.device) {
      var d = '';
      try { d = (crypto && crypto.randomUUID) ? crypto.randomUUID() : ''; } catch (e) {}
      if (!d) { d = 'dev-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
      state.device = d;
      saveState();
    }
    return state.device;
  }

  /* ---------------- حماية: بيانات تجريبية ---------------- */
  // أسماء الأصناف اللي البرنامج بيرشّها أول مرة. لو كل أصناف الجهاز
  // من القائمة دي يبقى ده جهاز لسه متفتحش على بيانات حقيقية.
  var SEED_NAMES = ['بانادول أدفانسي', 'أوجمينتين', 'كونجيستال', 'فولتارين', 'زيرتيك', 'نيكسيوم', 'سيتال', 'جلوكوفاج'];
  function looksDemo() {
    var items = (D && D.items) || [];
    if (!items.length) { return false; }        // فاضي: مفيش حاجة تترفع أصلًا
    for (var i = 0; i < items.length; i++) {
      if (SEED_NAMES.indexOf(String(items[i].name || '').trim()) < 0) { return false; }
    }
    return items.length <= 9;
  }

  /* ---------------- الوقت (ساعة واحدة متزايدة) ---------------- */
  function stamp() {
    var t = Date.now();
    if (t <= S.lastStamp) { t = S.lastStamp + 1; }
    S.lastStamp = t;
    return new Date(t).toISOString();
  }
  function seedStamp() {
    var mx = 0;
    MAP.forEach(function (m) {
      (m.get() || []).forEach(function (r) { if (r && r.updatedAt) { var v = Date.parse(r.updatedAt); if (v > mx) { mx = v; } } });
    });
    S.lastStamp = mx || 0;
  }

  /* ---------------- المصادقة ---------------- */
  function base() { return String(CFG.url).replace(/\/+$/, ''); }
  // لازم يطابق Site URL / Redirect allow list في Supabase بالظبط.
  // بنشيل index.html عشان يفضل دايمًا https://.../arq/
  function redirectTo() {
    var p = String(location.pathname || '/').replace(/index\.html?$/i, '');
    return location.origin + p;
  }

  function signIn() {
    state.oauthAt = Date.now();
    saveState();
    note('auth', 'بيبدأ الدخول بجوجل');
    var u = base() + '/auth/v1/authorize?provider=' + encodeURIComponent(CFG.provider || 'google') +
      '&redirect_to=' + encodeURIComponent(redirectTo());
    location.href = u;
  }

  function jwtEmail(tk) {
    try {
      var p = String(tk || '').split('.')[1] || '';
      p = p.replace(/-/g, '+').replace(/_/g, '/');
      while (p.length % 4) { p += '='; }
      var j = JSON.parse(atob(p));
      return (j && j.email) ? String(j.email) : '';
    } catch (e) { return ''; }
  }

  function setSession(p) {
    if (!p || !p.access_token) { return false; }
    auth = {
      access_token: p.access_token,
      refresh_token: p.refresh_token || '',
      expires_at: Date.now() + (Number(p.expires_in || 3600) * 1000),
      email: p.email || jwtEmail(p.access_token) || (auth && auth.email) || ''
    };
    saveAuth();
    return true;
  }

  // ماجيك لينك: بنبعت كود/لينك على الإيميل، والدخول بيتم على نفس المتصفح
  function magicSend(email) {
    email = String(email || '').trim();
    if (!email || email.indexOf('@') < 1) { return Promise.reject(new Error('اكتب إيميل صحيح')); }
    return fetch(base() + '/auth/v1/otp', {
      method: 'POST',
      headers: { 'apikey': CFG.anonKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email, create_user: true, gotrue_meta_security: {}, redirect_to: redirectTo() })
    }).then(function (r) {
      return r.text().then(function (txt) {
        var j = null;
        try { j = txt ? JSON.parse(txt) : null; } catch (e) {}
        if (!r.ok) {
          throw new Error((j && (j.msg || j.message || j.error_description || j.error)) || txt || ('HTTP ' + r.status));
        }
        state.magic = { email: email, at: new Date().toISOString() };
        saveState();
        note('auth', 'اتبعت ماجيك لينك على ' + email);
        return true;
      });
    });
  }

  function hashParams(h) {
    var p = {};
    String(h || '').replace(/^#/, '').split('&').forEach(function (kv) {
      var i = kv.indexOf('=');
      if (i > 0) { p[decodeURIComponent(kv.slice(0, i))] = decodeURIComponent(kv.slice(i + 1).replace(/\+/g, ' ')); }
    });
    return p;
  }

  function takeHashSession() {
    var h = location.hash || '';
    if (h.indexOf('access_token=') < 0) { return false; }
    var p = hashParams(h);
    if (!setSession(p)) { return false; }
    note('auth', 'دخل بجلسة من اللينك');
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {}
    return true;
  }

  // بيرجّع Promise<boolean>: هل دخلنا بجلسة جاية من اللينك؟
  function handleAuthRedirect() {
    var h = location.hash || '';
    var q = location.search || '';
    // الأخطاء ممكن ترجع في الـhash أو في الـquery — الاتنين لازم يبانوا
    if (h.indexOf('error=') >= 0 || q.indexOf('error=') >= 0) {
      var e = hashParams(h.indexOf('error=') >= 0 ? h : q);
      var why = String(e.error_description || e.error || 'خطأ مش معروف');
      if (e.error_code) { why += ' [' + e.error_code + ']'; }
      try { history.replaceState(null, '', location.pathname); } catch (x) {}
      showAuth('فشل الدخول بجوجل: ' + why);
      return Promise.resolve(false);
    }
    if (takeHashSession()) {
      state.oauthAt = 0;
      showAuth('تم تسجيل الدخول: ' + (auth.email || '—'), 'ok');
      return Promise.resolve(true);
    }
    var th = /(?:^|[?&])token_hash=([^&]+)/.exec(q);
    var ty = /(?:^|[?&])type=([^&]+)/.exec(q);
    if (th) {
      return fetch(base() + '/auth/v1/verify', {
        method: 'POST',
        headers: { 'apikey': CFG.anonKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: ty ? decodeURIComponent(ty[1]) : 'magiclink', token_hash: decodeURIComponent(th[1]) })
      }).then(function (r) {
        return r.text().then(function (txt) {
          var j = null;
          try { j = txt ? JSON.parse(txt) : null; } catch (x) {}
          if (!r.ok) { throw new Error((j && (j.msg || j.message || j.error_description || j.error)) || txt || ('HTTP ' + r.status)); }
          return j;
        });
      }).then(function (j) {
        var ok = setSession(j);
        if (ok) { note('auth', 'دخل بالماجيك لينك'); }
        try { history.replaceState(null, '', location.pathname); } catch (x) {}
        return ok;
      }).catch(function (err) {
        note('auth', 'فشل تأكيد اللينك: ' + ((err && err.message) || err));
        return false;
      });
    }
    // السيرفر بيرجّع code بدل توكن لو الـflow بقى PKCE
    var cm = /(?:^|[?&])code=([^&]+)/.exec(q);
    if (cm) {
      var ver = '';
      try { ver = localStorage.getItem('arq.sync.pkce.v1') || ''; } catch (x) {}
      if (!ver) {
        showAuth('السيرفر رجّع code بدل توكن، ومفيش code verifier محفوظ على الجهاز. جرّب الدخول تاني من نفس التاب من غير ما تقفل الصفحة.');
        try { history.replaceState(null, '', location.pathname); } catch (x) {}
        return Promise.resolve(false);
      }
      return fetch(base() + '/auth/v1/token?grant_type=pkce', {
        method: 'POST',
        headers: { 'apikey': CFG.anonKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ auth_code: decodeURIComponent(cm[1]), code_verifier: ver })
      }).then(function (r) {
        return r.text().then(function (txt) {
          var j = null;
          try { j = txt ? JSON.parse(txt) : null; } catch (x) {}
          if (!r.ok) { throw new Error((j && (j.msg || j.message || j.error_description || j.error)) || txt || ('HTTP ' + r.status)); }
          return j;
        });
      }).then(function (j) {
        try { localStorage.removeItem('arq.sync.pkce.v1'); } catch (x) {}
        try { history.replaceState(null, '', location.pathname); } catch (x) {}
        if (setSession(j)) { state.oauthAt = 0; showAuth('تم تسجيل الدخول: ' + (auth.email || '—'), 'ok'); return true; }
        showAuth('السيرفر رجّع رد من غير توكن.');
        return false;
      }).catch(function (err) {
        showAuth('فشل تبديل الـcode: ' + ((err && err.message) || err));
        return false;
      });
    }

    // رجع من جوجل من غير جلسة ومن غير خطأ
    var backAt = Number(state.oauthAt || 0);
    if (!auth && backAt && (Date.now() - backAt) < 30 * 60 * 1000) {
      state.oauthAt = 0;
      saveState();
      showAuth('رجعت من جوجل بس مفيش جلسة. اللي رجع في اللينك: ' + (q || '(مفيش أي بارامترات)') + (h ? ' + hash' : ''));
    }
    return Promise.resolve(false);
  }

  function token() {
    if (!auth || !auth.access_token) { return Promise.resolve(null); }
    if (auth.expires_at && Date.now() < auth.expires_at - 60000) { return Promise.resolve(auth.access_token); }
    if (!auth.refresh_token) { return Promise.resolve(auth.access_token); }
    return fetch(base() + '/auth/v1/token?grant_type=refresh_token', {
      method: 'POST',
      headers: { 'apikey': CFG.anonKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: auth.refresh_token })
    }).then(function (r) { return r.json(); }).then(function (j) {
      if (!j || !j.access_token) { throw new Error('الجلسة انتهت — سجّل الدخول تاني'); }
      auth.access_token = j.access_token;
      auth.refresh_token = j.refresh_token || auth.refresh_token;
      auth.expires_at = Date.now() + (Number(j.expires_in || 3600) * 1000);
      saveAuth();
      return auth.access_token;
    });
  }

  function rpc(fn, body) {
    return token().then(function (tk) {
      if (!tk) { throw new Error('مش مسجل دخول'); }
      return fetch(base() + '/rest/v1/rpc/' + fn, {
        method: 'POST',
        headers: { 'apikey': CFG.anonKey, 'Authorization': 'Bearer ' + tk, 'Content-Type': 'application/json' },
        body: JSON.stringify(body || {})
      });
    }).then(function (r) {
      return r.text().then(function (txt) {
        var j = null;
        try { j = txt ? JSON.parse(txt) : null; } catch (e) {}
        if (!r.ok) {
          var m = (j && (j.message || j.msg || j.error_description || j.error)) || txt || ('HTTP ' + r.status);
          var err = new Error(m);
          err.status = r.status;
          err.code = j && j.code;
          throw err;
        }
        return j;
      });
    });
  }

  /* ---------------- تسجيل التغييرات ---------------- */
  function rowKey(t, id) { return t + '|' + id; }

  function settingsPayload() {
    return { settings: D.settings || {}, seq: D.seq || { sale: 1, pur: 1 } };
  }

  function detect() {
    var changes = [];
    MAP.forEach(function (m) {
      var rows = m.get() || [];
      var prevMap = S.snap[m.t] || {};
      var prevRows = S.prev[m.t] || {};
      var cur = {}, curRows = {};
      rows.forEach(function (r) {
        if (!r || !r.id) { return; }
        var j = JSON.stringify(r);
        cur[r.id] = j; curRows[r.id] = r;
        if (prevMap[r.id] !== j) { changes.push({ t: m.t, id: r.id, row: r }); }
      });
      Object.keys(prevMap).forEach(function (id) {
        if (!cur[id]) { changes.push({ t: m.t, id: id, removed: true, last: prevRows[id] }); }
      });
      S.snap[m.t] = cur;
      S.prev[m.t] = curRows;
    });

    // الإعدادات + ترقيم الفواتير
    var sp = JSON.stringify(settingsPayload());
    if (S.settingsJson !== undefined && S.settingsJson !== sp && state.pharmacy) {
      changes.push({ t: 'settings', id: state.pharmacy.id, row: settingsPayload() });
    }
    S.settingsJson = sp;
    return changes;
  }

  function collect() {
    if (S.applying || !state.pharmacy) { return; }
    var ch = detect();
    if (!ch.length) { return; }
    ch.forEach(function (c) {
      if (c.t === 'settings') {
        outbox['settings|' + c.id] = { t: 'settings', id: c.id, u: stamp(), d: false, data: c.row };
        return;
      }
      if (c.removed) {
        var last = c.last || {};
        tombs[c.id] = true;
        outbox[rowKey(c.t, c.id)] = { t: c.t, id: c.id, u: stamp(), d: true, data: last };
      } else {
        c.row.updatedAt = stamp();
        outbox[rowKey(c.t, c.id)] = { t: c.t, id: c.id, u: c.row.updatedAt, d: false, data: c.row };
        S.snap[c.t] = S.snap[c.t] || {};
        S.snap[c.t][c.id] = JSON.stringify(c.row);
      }
    });
    saveOutbox();
    setStatus('pending');
    schedule(1500);
  }

  function pendingCount() { return Object.keys(outbox).length; }

  /* ---------------- دفع ---------------- */
  function pushOnce() {
    var keys = Object.keys(outbox);
    if (!keys.length) { return Promise.resolve(0); }
    var batch = keys.slice(0, 200).map(function (k) { return outbox[k]; });
    return rpc('arq_push', { p_pharmacy: state.pharmacy.id, p_device: deviceId(), p_changes: batch })
      .then(function (res) {
        var sent = {};
        batch.forEach(function (c) { sent[rowKey(c.t, c.id)] = true; });
        // اللي اترفض لأنه أقدم: السيرفر أحدث، فبنشيله من الطابور ونسجل التعارض
        var conflicts = (res && res.conflicts) || [];
        var conflictIds = {};
        conflicts.forEach(function (c) {
          conflictIds[rowKey(c.t, c.id)] = c;
        });
        // الصفوف اللي دخلت (applied) أو اتخطّت (skipped) خلصت من الطابور في الحالتين،
        // لأن السيرفر بقى فيه النسخة الصح. الـ pull اللي بعد كده هو اللي بيجيب الحقيقة.
        Object.keys(sent).forEach(function (k) { delete outbox[k]; });
        saveOutbox();
        if (conflicts.length) {
          conflicts.forEach(function (c) { note('conflict', 'تعارض في ' + c.t + ' — السيرفر أحدث'); });
        }
        return batch.length;
      });
  }

  /* ---------------- سحب ---------------- */
  function applyRows(t, rows) {
    var m = BY_TABLE[t];
    if (!m) { return 0; }
    var arr = m.get();
    if (!Array.isArray(arr)) { arr = []; m.set(arr); }
    var byId = {};
    for (var i = 0; i < arr.length; i++) { if (arr[i] && arr[i].id) { byId[arr[i].id] = i; } }
    var n = 0;

    rows.forEach(function (r) {
      if (!r || !r.id) { return; }
      var idx = byId[r.id];
      var local = (idx === undefined) ? null : arr[idx];
      var su = Date.parse(r.u || 0) || 0;
      var lu = local ? (Date.parse(local.updatedAt || 0) || 0) : -1;

      if (r.d) {                                   // محذوف في السحابة
        if (idx !== undefined) { arr.splice(idx, 1); reindex(byId, arr); n++; }
        delete outbox[rowKey(t, r.id)];
        return;
      }
      if (idx === undefined) {                     // جديد محليًا
        arr.push(r.data); byId[r.id] = arr.length - 1; n++;
        return;
      }
      if (su > lu) {                               // السحابة أحدث
        if (outbox[rowKey(t, r.id)]) {
          note('conflict', 'التغيير المحلي في ' + t + ' اتبدل بنسخة السحابة');
          delete outbox[rowKey(t, r.id)]; saveOutbox();
        }
        arr[idx] = r.data; n++;
      }
    });
    if (n) { m.set(arr); }
    return n;
  }
  function reindex(byId, arr) {
    Object.keys(byId).forEach(function (k) { delete byId[k]; });
    for (var i = 0; i < arr.length; i++) { if (arr[i] && arr[i].id) { byId[arr[i].id] = i; } }
  }

  function applySettings(rows) {
    var r = rows && rows[0];
    if (!r || !r.data) { return 0; }
    var su = Date.parse(r.u || 0) || 0;
    var lu = Date.parse((state.settingsU || 0)) || 0;
    if (su <= lu) { return 0; }
    if (r.data.settings) { D.settings = r.data.settings; }
    if (r.data.seq) {
      D.seq = D.seq || { sale: 1, pur: 1 };
      D.seq.sale = Math.max(Number(D.seq.sale) || 1, Number(r.data.seq.sale) || 1);
      D.seq.pur = Math.max(Number(D.seq.pur) || 1, Number(r.data.seq.pur) || 1);
    }
    state.settingsU = r.u;
    return 1;
  }

  function pullOnce(full) {
    var since = full ? null : (state.cursor || null);
    return rpc('arq_pull', { p_pharmacy: state.pharmacy.id, p_since: since }).then(function (res) {
      if (!res || !res.tables) { return 0; }
      S.applying = true;
      var n = 0;
      Object.keys(res.tables).forEach(function (t) {
        if (t === 'settings') { n += applySettings(res.tables[t]); return; }
        n += applyRows(t, res.tables[t]);
      });
      state.cursor = res.server_at;
      state.lastSync = new Date().toISOString();
      state.lastError = '';
      saveState();
      if (n) { saveApp(); renderApp(); }
      S.applying = false;
      // مزامنة اللقطة بعد التطبيق عشان ما نعتبرهاش تغيير محلي
      MAP.forEach(function (m) {
        var cur = {};
        (m.get() || []).forEach(function (r) { if (r && r.id) { cur[r.id] = JSON.stringify(r); } });
        S.snap[m.t] = cur;
      });
      S.settingsJson = JSON.stringify(settingsPayload());
      return n;
    });
  }

  /* ---------------- رفع كل اللي على الجهاز (أول مرة) ---------------- */
  function enqueueAll() {
    MAP.forEach(function (m) {
      (m.get() || []).forEach(function (r) {
        if (!r || !r.id) { return; }
        if (!r.updatedAt) { r.updatedAt = stamp(); }
        outbox[rowKey(m.t, r.id)] = { t: m.t, id: r.id, u: r.updatedAt, d: false, data: r };
      });
    });
    if (state.pharmacy) {
      outbox['settings|' + state.pharmacy.id] = { t: 'settings', id: state.pharmacy.id, u: stamp(), d: false, data: settingsPayload() };
    }
    saveOutbox();
    setStatus('pending');
  }

  /* ---------------- أول مرة على جهاز: تبنّي نسخة السحابة ---------------- */
  function firstSyncFor(ph) {
    return rpc('arq_pull', { p_pharmacy: ph.id, p_since: null }).then(function (res) {
      var total = 0;
      Object.keys((res && res.tables) || {}).forEach(function (t) { total += ((res.tables[t] || []).length); });
      if (!total) {
        // السحابة فاضية: ارفع اللي على الجهاز
        note('init', 'السحابة فاضية — رفعنا بيانات الجهاز');
        enqueueAll();
        return syncAll();
      }
      // السحابة فيها بيانات: امسح المحلي (ممكن يكون بيانات تجريبية) وخد نسخة السحابة
      S.applying = true;
      outbox = {}; tombs = {}; saveOutbox(); saveTombs();
      MAP.forEach(function (m) { m.set([]); });
      S.applying = false;
      state.cursor = null;
      state.settingsU = 0;
      saveState();
      return pullOnce(true).then(function () {
        note('init', 'اتاخدت نسخة السحابة (' + total + ' صف)');
        return total;
      });
    });
  }

  /* ---------------- الدورة الكاملة ---------------- */
  function syncAll() {
    if (!state.pharmacy || !auth) { return Promise.resolve(); }
    if (S.busy) { S.again = true; return S.running || Promise.resolve(); }
    if (!S.online) { setStatus('offline'); return Promise.resolve(); }
    S.busy = true; setStatus('syncing');
    var pushed = 0;
    S.running = pushOnce()
      .then(function (n) { pushed = n; return pullOnce(false); })
      .then(function () { return pushOnce(); })     // لو الـ pull جاب حاجات جديدة
      .then(function () {
        S.busy = false; S.running = null;
        setStatus(pendingCount() ? 'pending' : 'ok');
        state.lastError = '';
        saveState();
        paint();
        if (S.again) { S.again = false; return syncAll(); }
        return pushed;
      })
      .catch(function (e) {
        S.busy = false; S.running = null;
        state.lastError = (e && e.message) || String(e);
        saveState();
        note('error', state.lastError);
        setStatus(/Failed to fetch|NetworkError|load failed/i.test(state.lastError) ? 'offline' : 'error');
        paint();
      });
    return S.running;
  }

  var pending = null;
  function schedule(ms) {
    if (pending) { clearTimeout(pending); }
    pending = setTimeout(function () { pending = null; syncAll(); }, ms || 3000);
  }

  function setStatus(s) { S.status = s; paint(); }

  /* ---------------- الواجهة (شريحة صغيرة + لوحة) ---------------- */
  var chip = null;
  function paint() {
    if (!chip) { return; }
    var txt = '', cls = '';
    if (state.lastAuthError && !auth) { txt = 'السحابة: خطأ دخول'; cls = 'bad'; }
    else if (!auth) { txt = 'السحابة: مش مسجل'; cls = 'off'; }
    else if (!state.pharmacy) { txt = 'السحابة: مفيش صيدلية'; cls = 'off'; }
    else if (S.status === 'offline') { txt = 'السحابة: أوفلاين' + (pendingCount() ? ' · ' + pendingCount() + ' في الانتظار' : ''); cls = 'off'; }
    else if (S.status === 'error') { txt = 'السحابة: خطأ'; cls = 'bad'; }
    else if (S.status === 'syncing') { txt = 'السحابة: بيزامن…'; cls = 'busy'; }
    else if (pendingCount()) { txt = 'السحابة: ' + pendingCount() + ' في الانتظار'; cls = 'busy'; }
    else { txt = 'السحابة: متزامن'; cls = 'ok'; }
    chip.textContent = txt;
    chip.className = 'arqsync-chip ' + cls;
    chip.style.display = CFG.hideChip ? 'none' : '';
  }

  function fmt(iso) {
    if (!iso) { return '—'; }
    try { return new Date(iso).toLocaleString('ar-EG'); } catch (e) { return iso; }
  }

  function panel() {
    var rows = [];
    rows.push('<div class="arqsync-card">');
    if (!auth) {
      rows.push('<p class="small muted">المزامنة محتاجة تسجيل دخول بحساب الصيدلية. البيانات بتتخزن في مشروع Supabase بتاعك لوحده.</p>');
      rows.push('<div class="row" style="gap:8px"><input class="inp" id="arqSyncEmail" type="email" inputmode="email" autocomplete="email" placeholder="الإيميل بتاعك" style="flex:1"></div>');
      rows.push('<button class="btn primary wide" id="arqSyncMagic" style="margin-top:8px">ابعتلي ماجيك لينك على الإيميل</button>');
      rows.push('<p class="small muted" id="arqSyncMsg" style="margin-top:8px">' + (state.magic ? 'اتبعت لينك على ' + state.magic.email + ' — افتحه من نفس المتصفح وهتدخل لوحدك.' : 'الماجيك لينك بيفتح من المتصفح اللي طلبه.') + '</p>');
      rows.push('<p class="small muted" style="margin-top:14px">أو</p>');
      rows.push('<button class="btn ghost wide" id="arqSyncLogin">تسجيل الدخول بجوجل</button>');
    } else if (!state.pharmacy) {
      rows.push('<p class="small muted">مسجل دخول: ' + (auth.email || '—') + '</p>');
      if (looksDemo()) {
        rows.push('<p class="small" style="color:#b3261e">الجهاز ده لسه فيه البيانات التجريبية اللي البرنامج بيرشّها أول مرة، فمش هنرفعها للسحابة. افتح البرنامج من الجهاز اللي فيه بياناتك الحقيقية واعمل الصيدلية من هناك. ولو ده فعلًا جهاز جديد وعايز تبدأ فاضي، امسح البيانات التجريبية من البرنامج الأول (بداية جديدة) وبعدين ارجع هنا.</p>');
      }
      rows.push('<button class="btn primary wide" id="arqSyncCreate">إنشاء صيدلية على السحابة</button>');
      rows.push('<div class="row" style="gap:8px;margin-top:8px"><input class="inp" id="arqSyncCode" placeholder="كود الدعوة (لجهاز تاني)" style="flex:1"><button class="btn" id="arqSyncJoin">انضمام</button></div>');
    } else {
      rows.push('<p class="small">الصيدلية: <b>' + (state.pharmacy.name || '—') + '</b> · ' + (state.pharmacy.role === 'owner' ? 'مالك' : 'موظف') + '</p>');
      if (state.pharmacy.invite_code) {
        rows.push('<p class="small muted">كود الدعوة للأجهزة التانية: <b style="letter-spacing:2px">' + state.pharmacy.invite_code + '</b></p>');
      }
      rows.push('<p class="small muted">آخر مزامنة: ' + fmt(state.lastSync) + ' · في الانتظار: ' + pendingCount() + '</p>');
      if (state.lastError) { rows.push('<p class="small" style="color:#b3261e">آخر خطأ: ' + state.lastError + '</p>'); }
      rows.push('<div class="row" style="gap:8px;margin-top:8px">');
      rows.push('<button class="btn primary" id="arqSyncNow" style="flex:1">زامن دلوقتي</button>');
      rows.push('<button class="btn ghost" id="arqSyncOut">خروج</button>');
      rows.push('</div>');
    }
    if (state.lastAuthError) {
      rows.push('<p class="small" style="color:#b3261e">آخر خطأ دخول: ' + state.lastAuthError + '</p>');
    }
    var lastAll = log.slice(-6).reverse();
    if (lastAll.length) {
      rows.push('<h2 class="sec">آخر الأحداث<span class="ln"></span></h2>');
      lastAll.forEach(function (l) {
        rows.push('<p class="small muted">' + fmt(l.at) + ' — ' + l.kind + ': ' + l.msg + '</p>');
      });
    }
    rows.push('</div>');
    return rows.join('');
  }

  function openPanel() {
    if (typeof openSheet === 'function') {
      openSheet('المزامنة مع السحابة', panel(), bindPanel);
    } else {
      var w = document.createElement('div');
      w.id = 'arqSyncModal';
      w.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:99999;display:flex;align-items:flex-end';
      w.innerHTML = '<div style="background:#fff;width:100%;max-height:85%;overflow:auto;border-radius:16px 16px 0 0;padding:16px">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px"><b>المزامنة مع السحابة</b>' +
        '<button id="arqSyncClose" style="border:0;background:transparent;font-size:22px">×</button></div>' + panel() + '</div>';
      document.body.appendChild(w);
      w.querySelector('#arqSyncClose').onclick = function () { w.remove(); };
      bindPanel();
    }
  }

  function bindPanel() {
    var el = function (id) { return document.getElementById(id); };
    if (el('arqSyncLogin')) { el('arqSyncLogin').onclick = signIn; }
    if (el('arqSyncMagic')) {
      el('arqSyncMagic').onclick = function () {
        var inp = el('arqSyncEmail');
        var em = (inp && inp.value) || (state.magic && state.magic.email) || '';
        var btn = el('arqSyncMagic'), msg = el('arqSyncMsg');
        if (btn) { btn.disabled = true; btn.textContent = 'بيبعت…'; }
        magicSend(em).then(function () {
          if (msg) { msg.textContent = 'اتبعت اللينك على ' + em + ' — افتحه من نفس المتصفح وهتدخل لوحدك.'; }
          if (btn) { btn.textContent = 'اتبعت ✓'; }
        }).catch(function (e) {
          if (msg) { msg.textContent = 'مش عارف أبعت: ' + ((e && e.message) || e); }
          if (btn) { btn.disabled = false; btn.textContent = 'ابعتلي ماجيك لينك على الإيميل'; }
        });
      };
    }
    if (el('arqSyncCreate')) {
      el('arqSyncCreate').onclick = function () {
        if (looksDemo()) {
          note('guard', 'الجهاز فيه بيانات تجريبية — مرفعناهاش للسحابة');
          openPanel();
          return;
        }
        var nm = (D.settings && D.settings.pharmacy) || '';
        if (!nm) { nm = prompt('اسم الصيدلية؟') || ''; }
        if (!nm) { return; }
        rpc('arq_create_pharmacy', { p_name: nm }).then(function (ph) {
          state.pharmacy = ph; saveState();
          note('tenant', 'اتعملت صيدلية على السحابة');
          return firstSyncFor(ph);
        }).then(function () { openPanel(); syncAll(); }).catch(function (e) { alert(e.message); });
      };
    }
    if (el('arqSyncJoin')) {
      el('arqSyncJoin').onclick = function () {
        var code = (el('arqSyncCode') || {}).value || '';
        if (!code) { return; }
        rpc('arq_join_pharmacy', { p_code: code }).then(function (ph) {
          state.pharmacy = ph; saveState();
          note('tenant', 'انضم لصيدلية موجودة');
          return firstSyncFor(ph);
        }).then(function () { openPanel(); syncAll(); }).catch(function (e) { alert(e.message); });
      };
    }
    if (el('arqSyncNow')) { el('arqSyncNow').onclick = function () { syncAll().then(openPanel); }; }
    if (el('arqSyncOut')) {
      el('arqSyncOut').onclick = function () {
        if (!confirm('خروج من السحابة؟ البيانات المحلية هتفضل زي ما هي.')) { return; }
        auth = null; state = { device: state.device }; saveAuth(); saveState();
        openPanel(); paint();
      };
    }
  }

  function style() {
    var css = '' +
      '.arqsync-chip{position:fixed;left:10px;bottom:64px;z-index:9998;font:600 12px/1.2 system-ui,sans-serif;' +
      'padding:7px 10px;border-radius:999px;box-shadow:0 2px 8px rgba(0,0,0,.18);cursor:pointer;border:0}' +
      '.arqsync-chip.ok{background:#e6f4ea;color:#12602b}' +
      '.arqsync-chip.busy{background:#fff4e5;color:#8a5300}' +
      '.arqsync-chip.bad{background:#fdecea;color:#a11712}' +
      '.arqsync-chip.off{background:#eceff1;color:#37474f}';
    var s = document.createElement('style');
    s.textContent = css;
    document.head.appendChild(s);
  }

  /* ---------------- التهيئة ---------------- */
  function boot() {
    try { return boot2(); } catch (e) { window.__ARQSYNC_ERR = String(e) + ' | ' + ((e && e.stack) || ''); }
  }
  function boot2() {
    if (!attach()) { return setTimeout(boot, 400); }
    seedStamp();
    deviceId();
    if (MODE === 'ls') { try { S.rawSeen = localStorage.getItem(APP.key); } catch (e) {} }

    // لقطة البداية
    MAP.forEach(function (m) {
      var cur = {}, rows = {};
      (m.get() || []).forEach(function (r) { if (r && r.id) { cur[r.id] = JSON.stringify(r); rows[r.id] = r; } });
      S.snap[m.t] = cur; S.prev[m.t] = rows;
    });
    S.settingsJson = JSON.stringify(settingsPayload());

    // لف دالة الحفظ (مش في وضع localStorage)
    if (MODE !== 'ls' && typeof APP.save === 'function' && !window.__arqSyncWrapped) {
      var _save = APP.save;
      var wrapped = function () {
        try { collect(); } catch (e) {}
        return _save.apply(this, arguments);
      };
      if (MODE === 'hook') { window.__ARQ.save = wrapped; APP.save = wrapped; window.__ARQ_SYNC_SAVED = collect; }
      else { window.save = wrapped; APP.save = wrapped; }
      window.__arqSyncWrapped = true;
    }
    // في وضع localStorage: نراقب الملف ونرفع أي تغيير
    if (MODE === 'ls') {
      setInterval(function () {
        var raw = null;
        try { raw = localStorage.getItem(APP.key); } catch (e) { return; }
        if (!raw || raw === S.rawSeen) { return; }
        S.rawSeen = raw;
        try { D = JSON.parse(raw); } catch (e) { return; }
        collect();
      }, 2500);
    }

    // شريحة الحالة
    style();
    chip = document.createElement('button');
    chip.className = 'arqsync-chip off';
    chip.type = 'button';
    chip.onclick = openPanel;
    document.body.appendChild(chip);
    paint();

    window.addEventListener('online', function () { S.online = true; paint(); syncAll(); });
    window.addEventListener('offline', function () { S.online = false; paint(); });
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) { syncAll(); }
    });
    setInterval(function () {
      if (!document.hidden && S.online) { syncAll(); }
    }, 45000);

    if (auth && state.pharmacy) {
      if (MODE === 'ls') {
        pullOnce(false).then(function (n) {
          if (n > 0) {
            saveApp();
            try {
              if (!sessionStorage.getItem('arq.sync.reloaded')) {
                sessionStorage.setItem('arq.sync.reloaded', '1');
                location.reload();
              }
            } catch (e) {}
          }
          try { sessionStorage.removeItem('arq.sync.reloaded'); } catch (e) {}
          return syncAll();
        }).catch(function () { syncAll(); });
      } else {
        syncAll();
      }
    }
  }

  // واجهة للاختبار والاستخدام اليدوي
  window.ARQSYNC = {
    signIn: signIn,
    magicLink: magicSend,
    authRedirect: handleAuthRedirect,
    status: function () {
      return {
        signedIn: !!auth, email: auth ? auth.email : null, pharmacy: state.pharmacy || null,
        pending: pendingCount(), lastSync: state.lastSync || null, lastError: state.lastError || '',
        online: S.online, status: S.status, lastAuthError: state.lastAuthError || '',
        redirectTo: redirectTo(), log: log.slice(-10)
      };
    },
    sync: syncAll,
    push: pushOnce,
    pull: pullOnce,
    adopt: firstSyncFor,
    enqueueAll: enqueueAll,
    _state: function () { return state; },
    _outbox: function () { return outbox; }
  };

  var __authGot = handleAuthRedirect();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { setTimeout(boot, 600); });
  } else {
    setTimeout(boot, 600);
  }
  __authGot.then(function (got) {
    if (got) { try { paint(); if (auth && state.pharmacy) { syncAll(); } } catch (e) {} }
  });
})();

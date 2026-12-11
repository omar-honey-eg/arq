/* أقرباذين — service worker */
var CACHE='aqr-shell-v3';
var SHELL=['./index.html','./pharmacy.webmanifest','./drugs.json'];

self.addEventListener('install',function(e){
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(function(c){
    return Promise.all(SHELL.map(function(u){
      return c.add(new Request(u,{cache:'reload'})).catch(function(){});
    }));
  }));
});

self.addEventListener('activate',function(e){
  e.waitUntil(caches.keys().then(function(keys){
    return Promise.all(keys.map(function(k){if(k!==CACHE)return caches.delete(k);}));
  }).then(function(){return self.clients.claim();}));
});

self.addEventListener('fetch',function(e){
  var req=e.request;
  if(req.method!=='GET')return;
  var url=new URL(req.url);
  if(url.origin!==location.origin)return;
  var isDoc=req.mode==='navigate'||/(index|pharmacy)\.html$/.test(url.pathname);
  if(isDoc){
    /* network-first: أي نسخة جديدة تظهر فورًا، والكاش للطوارئ */
    e.respondWith(fetch(req,{cache:'no-store'}).then(function(r){
      var cp=r.clone();
      caches.open(CACHE).then(function(c){c.put('./index.html',cp);});
      return r;
    }).catch(function(){
      return caches.match('./index.html').then(function(r){return r||fetch(req);});
    }));
    return;
  }
  var isCode=/\.js$/i.test(url.pathname);
  if(isCode){
    /* network-first للكود: أي تحديث للمزامنة/الإعدادات يوصل فورًا، والكاش للطوارئ */
    e.respondWith(fetch(req,{cache:'no-store'}).then(function(r){
      var cp=r.clone();
      caches.open(CACHE).then(function(c){c.put(req,cp);});
      return r;
    }).catch(function(){
      return caches.match(req,{ignoreSearch:true}).then(function(hit){return hit||fetch(req);});
    }));
    return;
  }
  e.respondWith(caches.match(req,{ignoreSearch:true}).then(function(hit){
    if(hit)return hit;
    return fetch(req).then(function(r){
      var cp=r.clone();
      caches.open(CACHE).then(function(c){c.put(req,cp);});
      return r;
    }).catch(function(){return hit;});
  }));
});

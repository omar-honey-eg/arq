/* أقرباذين — service worker (stale-while-revalidate) */
var VERSION='b1796991422';
var CACHE='aqr-shell-'+VERSION;
var SHELL=['./index.html','./pharmacy.html','./pharmacy.webmanifest','./drugs.json'];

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
    return Promise.all(keys.map(function(k){
      if(k!==CACHE&&k.indexOf('aqr-shell-')===0)return caches.delete(k);
    }));
  }).then(function(){return self.clients.claim();}));
});

/* قدّم المحفوظ فورًا وحدّث في الخلفية */
function swr(e,req){
  e.respondWith(caches.open(CACHE).then(function(c){
    return c.match(req,{ignoreSearch:true}).then(function(hit){
      var net=fetch(req,{cache:'no-store'}).then(function(r){
        if(r&&r.ok){try{c.put(req,r.clone());}catch(err){}}
        return r;
      }).catch(function(){return null;});
      if(hit){e.waitUntil(net);return hit;}
      return net.then(function(r){
        if(r)return r;
        return c.match(req,{ignoreSearch:true}).then(function(h){
          return h||new Response('',{status:504,statusText:'offline'});
        });
      });
    });
  }));
}

self.addEventListener('fetch',function(e){
  var req=e.request;
  if(req.method!=='GET')return;
  var url=new URL(req.url);
  if(url.origin!==location.origin)return;
  swr(e,req);
});

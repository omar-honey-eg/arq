/* أجزخانة — service worker (نسخة الاستقرار: شبكة أولًا والكاش للطوارئ) */
var CACHE='aqr-shell-safe13';
var SHELL=['./index.html','./pharmacy.html','./pharmacy.webmanifest','./drugs.json'];

self.addEventListener('install',function(e){
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(function(c){
    return Promise.all(SHELL.map(function(u){
      return c.add(new Request(u,{cache:'reload'})).catch(function(){});
    }));
  }).catch(function(){}));
});

self.addEventListener('activate',function(e){
  e.waitUntil(caches.keys().then(function(keys){
    return Promise.all(keys.map(function(k){
      if(k!==CACHE&&k.indexOf('aqr-shell')===0)return caches.delete(k);
    })).catch(function(){});
  }).then(function(){return self.clients.claim();}).catch(function(){}));
});

function docKey(url){
  return /\/$/.test(url.pathname)||/index\.html$/.test(url.pathname)||/pharmacy\.html$/.test(url.pathname);
}

self.addEventListener('fetch',function(e){
  var req=e.request;
  if(!req||req.method!=='GET')return;
  var url;
  try{url=new URL(req.url);}catch(err){return;}
  if(url.origin!==location.origin)return;
  try{
    if(req.mode==='navigate'||docKey(url)){
      e.respondWith(
        fetch(req,{cache:'no-store'}).then(function(r){
          if(r&&r.ok){try{caches.open(CACHE).then(function(c){c.put(req,r.clone());}).catch(function(){});}catch(err){}}
          return r;
        }).catch(function(){
          return caches.match(req,{ignoreSearch:true}).then(function(hit){
            if(hit)return hit;
            return caches.match('./index.html',{ignoreSearch:true}).then(function(h2){
              return h2||fetch(req);
            });
          }).catch(function(){return fetch(req);});
        })
      );
      return;
    }
    e.respondWith(
      caches.match(req,{ignoreSearch:true}).then(function(hit){
        if(hit)return hit;
        return fetch(req).then(function(r){
          if(r&&r.ok){try{caches.open(CACHE).then(function(c){c.put(req,r.clone());}).catch(function(){});}catch(err){}}
          return r;
        });
      }).catch(function(){return fetch(req);})
    );
  }catch(err){
    /* لو أي حاجة رمت، منسيبش الطلب يفشل — الشبكة تتولى */
  }
});
          return r;
        }).catch(function(){
          return caches.match(req,{ignoreSearch:true}).then(function(hit){
            if(hit)return hit;
            return caches.match('./index.html',{ignoreSearch:true}).then(function(h2){
              return h2||fetch(req);
            });
          }).catch(function(){return fetch(req);});
        })
      );
      return;
    }
    e.respondWith(
      caches.match(req,{ignoreSearch:true}).then(function(hit){
        if(hit)return hit;
        return fetch(req).then(function(r){
          if(r&&r.ok){try{caches.open(CACHE).then(function(c){c.put(req,r.clone());}).catch(function(){});}catch(err){}}
          return r;
        });
      }).catch(function(){return fetch(req);})
    );
  }catch(err){
    /* لو أي حاجة رمت، منسيبش الطلب يفشل — الشبكة تتولى */
  }
});

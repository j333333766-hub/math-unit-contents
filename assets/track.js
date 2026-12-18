/* ===========================================================
   학습 기록 보내기 (교사용 현황판과 짝을 이룸)

   각 콘텐츠 <head> 에 한 줄만 넣으면 된다.
     <script src="../assets/track.js?v=2" defer></script>
   목차(index.html)에서는 <script src="assets/track.js?v=2" defer></script>

   · 학생을 **번호**로만 구분한다. 이름·학년·반·계정은 받지 않는다.
     (한 태블릿을 여러 반이 돌려 쓰므로 학년·반은 오히려 걸림돌이었다.
      어느 반인지는 교사 현황판이 '수업 시간대'로 구분한다.)
   · 지난 시간 번호가 남아 있지 않도록 **일정 시간 뒤 자동으로 풀린다**.
     화면 오른쪽 위 '○번' 단추를 누르면 언제든 번호를 바꿀 수 있다.
   · 보내는 것 : 어떤 콘텐츠를 열었는지, 화면을 보고 있는지, 활동 전환,
                 정답·완료 표시가 떴는지, 그리고 **점수**(MKLOG.score). 답안 내용 자체는 보내지 않는다.
   · 기록 서버가 꺼져 있어도 콘텐츠는 그대로 동작한다.

   기록을 받는 곳은 두 가지다. 아래 설정에서 FB.databaseURL 이 적혀 있으면 **파이어베이스**로,
   비어 있으면 예전처럼 **Apps Script(구글 시트)** 로 보낸다.
     · 조창현 선생님 사이트(원본)  → 파이어베이스
     · 김해윤 선생님 사이트(사본)  → Apps Script  (tools/sync-khy.sh 가 FB 를 비워서 복사한다)
   파이어베이스 쪽이 말썽이면 FB.databaseURL 을 "" 로 비우기만 하면 곧바로 예전 방식으로 돌아간다.

   파이어베이스로 보낼 때도 SDK 를 불러오지 않는다(콘텐츠 한 개가 30~60KB 인데 SDK 가 150KB 다).
   익명 로그인 토큰을 받아 REST 로만 주고받는다.
   =========================================================== */
(function(){
  "use strict";

  /* ---------- 설정 : 배포 주소가 바뀌면 이 줄만 고친다 ---------- */
  var ENDPOINT = "https://script.google.com/macros/s/AKfycbzSgerg_gkoiA3y98x_xp3CCIqyKZV0A3CVfrUCjG8wBdd4hT3N8VabA2v_tfUvX2hslw/exec";

  /* 파이어베이스로 보낼 때만 채운다. 비어 있으면 위 ENDPOINT 로 간다.
     apiKey 는 웹에 드러나도 되는 값이다(권한은 파이어베이스 보안 규칙이 지킨다). */
  var FB = {
    databaseURL: "https://math-learning-log-default-rtdb.asia-southeast1.firebasedatabase.app",
    apiKey:      "AIzaSyAk7A11wjMPzvOpgPZZbsDlsypcOX7764k"
  };

  var BEAT_MS  = 25000;            /* 살아 있다는 신호 간격 */
  var HOLD_MS  = 50 * 60 * 1000;   /* 이만큼 안 쓰면 번호가 자동으로 풀린다(한 교시 + 쉬는 시간) */
  var CUR_MS   = 60000;            /* 지금 열린 수업이 무엇인지 다시 확인하는 간격 */
  var NO_KEY   = "mk.no";          /* 번호 저장 (옛 mk.id 는 버린다) */
  var Q_KEY    = "mk.queue";
  var AUTH_KEY = "mk.fbauth";      /* 익명 로그인 토큰 보관 */
  var MAX_NO   = 45;

  var FIRE = !!(FB.databaseURL && FB.apiKey);
  /* 사이트 맨 위 주소(assets/ 의 한 단계 위) — 불러오기 주소를 여기에 붙인다 */
  var BASE = (function(){ try{ var s = document.currentScript; return s && s.src ? new URL("../", s.src).href : null; }catch(e){ return null; } })();
  /* 교사가 현황판에서 콘텐츠를 미리 볼 때는 기록하지 않는다(번호도 묻지 않는다).
     현황판 안의 창으로 열렸거나, 주소에 ?mkview=1 을 붙여 새 탭으로 연 경우.
     새 탭은 목차로 옮겨 다녀도 그 탭이 닫힐 때까지 미리보기로 남는다. */
  var VIEW = (function(){
    try{
      if(/[?&]mkview=1/.test(location.search)) sessionStorage.setItem("mk.view", "1");
      if(sessionStorage.getItem("mk.view") === "1") return true;
    }catch(e){}
    try{ return window.top !== window && /\/teacher\//.test(window.top.location.pathname); }catch(e){ return false; }
  })();
  if(VIEW){
    var showView = function(){
      var b = document.createElement("div");
      b.textContent = "👁 교사 미리보기 · 기록 안 남음";
      b.style.cssText = "position:fixed;left:12px;bottom:12px;z-index:9999;font:700 12px/1 sans-serif;color:#fff;background:#475569cc;padding:7px 11px;border-radius:99px;pointer-events:none;";
      document.body.appendChild(b);
    };
    if(document.readyState === "loading") document.addEventListener("DOMContentLoaded", showView); else showView();
    return;
  }
  if((!FIRE && !ENDPOINT) || location.protocol === "file:") return;   /* 주소 미설정·로컬 파일이면 조용히 끔 */

  /* ---------- 페이지 이름 ---------- */
  var PAGE = (function(){
    var f = location.pathname.split("/").pop() || "index.html";
    return f.replace(/\.html?$/i, "") || "index";
  })();
  var SID = Math.random().toString(36).slice(2, 10);

  /* ---------- 학생 번호 ---------- */
  /* 저장 형태 : {n: 번호, t: 마지막으로 쓴 시각(ms)} */
  var NO = null;
  try{ localStorage.removeItem("mk.id"); }catch(e){}      /* 학년·반 쓰던 옛 기록은 지운다 */
  try{
    var saved = JSON.parse(localStorage.getItem(NO_KEY) || "null");
    if(saved && saved.n >= 1 && saved.n <= MAX_NO){
      /* 오래 묵은 번호는 지난 시간 학생 것이므로 쓰지 않는다 */
      if(Date.now() - (Number(saved.t) || 0) < HOLD_MS) NO = Number(saved.n);
      else localStorage.removeItem(NO_KEY);
    }
  }catch(e){}

  function keepNo(){
    if(!NO) return;
    try{ localStorage.setItem(NO_KEY, JSON.stringify({n:NO, t:Date.now()})); }catch(e){}
  }

  /* ---------- 보낼 것 모아 두기 ---------- */
  var Q = [];
  try{
    var q = JSON.parse(localStorage.getItem(Q_KEY) || "[]");
    if(q.length) Q = q.slice(-60);
    localStorage.removeItem(Q_KEY);
  }catch(e){}

  function visible(){ return document.visibilityState !== "hidden"; }
  function push(kind, detail, now, sc){
    var ev = {t:Date.now(), k:kind, p:PAGE, d:(detail || "").slice(0,150), v:visible() ? 1 : 0};
    if(typeof sc === "number" && isFinite(sc)) ev.sc = Math.round(sc);   /* 점수가 있는 콘텐츠용 */
    Q.push(ev);
    if(Q.length > 120) Q = Q.slice(-120);
    if(now) flush(false);
  }
  function flush(useBeacon){
    if(!NO || !Q.length) return;
    keepNo();                                  /* 쓰고 있는 동안에는 번호가 안 풀리게 */
    var batch = Q.splice(0, 60);
    if(FIRE) sendFB(batch, useBeacon);
    else     sendGAS(batch, useBeacon);
  }
  function requeue(batch){ Q = batch.concat(Q).slice(-120); }   /* 실패하면 다음 기회에 다시 */

  /* ---------- 보내는 길 1 : Apps Script (구글 시트) ---------- */
  function sendGAS(batch, useBeacon){
    var body = JSON.stringify({s:{n:NO, sid:SID}, e:batch});
    var sent = false;
    if(useBeacon && navigator.sendBeacon){
      try{
        sent = navigator.sendBeacon(ENDPOINT, new Blob([body], {type:"text/plain;charset=UTF-8"}));
      }catch(e){ sent = false; }
    }
    if(sent) return;
    if(!window.fetch){ Q = batch.concat(Q); return; }
    fetch(ENDPOINT, {
      method: "POST",
      mode: "no-cors",
      cache: "no-store",
      headers: {"Content-Type": "text/plain;charset=utf-8"},
      body: body
    })["catch"](function(){ requeue(batch); });
  }

  /* ---------- 보내는 길 2 : 파이어베이스 (REST) ----------
     · 익명 로그인으로 토큰을 받아 쓴다. 학생은 계정을 만들지 않는다.
     · 지금 열린 수업(/mk/current)이 없으면 보내지 않는다.
       Apps Script 판에서 "수업 시작을 눌러야 저장된다" 던 것과 같은 규칙인데,
       이번에는 서버가 버리는 게 아니라 아예 보내지 않는다.
     · 한 번 보낼 때 묶음 하나를 통째로 밀어 넣는다(/mk/ev/<수업시작ms>).
       시각은 기기 시계를 믿지 않고 서버가 찍게 한다(st). 묶음 안 이벤트의
       앞뒤 간격은 기기 시계로 재서 현황판이 되살린다.                        */
  var TOK = null;        /* {id, rt, exp} */
  var CUR = null;        /* 지금 열린 수업 {ms, g, c} */
  var CUR_AT = 0;
  var SRV_OFF = 0;       /* 이 태블릿 시계와 서버 시계의 차이 */
  try{ TOK = JSON.parse(localStorage.getItem(AUTH_KEY) || "null"); }catch(e){}

  function keepTok(){ try{ localStorage.setItem(AUTH_KEY, JSON.stringify(TOK)); }catch(e){} }
  function useTok(j){
    TOK = {id:j.idToken, rt:j.refreshToken, exp:Date.now() + (Number(j.expiresIn) || 3600) * 1000};
    keepTok();
    return TOK.id;
  }
  function jpost(url, body){
    return fetch(url, {method:"POST", cache:"no-store",
                       headers:{"Content-Type":"application/json"},
                       body:JSON.stringify(body)})
      .then(function(r){ return r.json(); });
  }
  function signUp(){
    return jpost("https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=" + FB.apiKey,
                 {returnSecureToken:true})
      .then(function(j){
        if(!j.idToken) throw new Error("anon");
        return useTok(j);
      });
  }
  /* 토큰을 받는 중이면 그 줄에 세운다. 이게 없으면 첫 화면에서 pullCurrent 와
     open 전송이 동시에 signUp 을 불러 익명 계정이 둘 생기고 왕복도 두 배가 된다.
     — 학생이 현황판에 늦게 뜨던 원인. */
  var TOKP = null;
  function token(){
    if(TOK && TOK.id && TOK.exp - Date.now() > 300000) return Promise.resolve(TOK.id);
    if(TOKP) return TOKP;
    var p = newToken();
    TOKP = p;
    function clear(){ if(TOKP === p) TOKP = null; }
    p.then(clear, clear);
    return p;
  }
  function newToken(){
    if(TOK && TOK.rt){
      return fetch("https://securetoken.googleapis.com/v1/token?key=" + FB.apiKey, {
        method:"POST", headers:{"Content-Type":"application/x-www-form-urlencoded"},
        body:"grant_type=refresh_token&refresh_token=" + encodeURIComponent(TOK.rt)
      }).then(function(r){ return r.json(); }).then(function(j){
        if(!j.id_token) throw new Error("refresh");
        return useTok({idToken:j.id_token, refreshToken:j.refresh_token, expiresIn:j.expires_in});
      })["catch"](function(){ TOK = null; return signUp(); });
    }
    return signUp();
  }
  function dbUrl(path, t){ return FB.databaseURL + path + ".json?auth=" + encodeURIComponent(t); }

  /* 지금 열린 수업이 무엇인지 확인한다 — 이것도 겹쳐 부르지 않게 줄을 세운다 */
  var CURP = null;
  function pullCurrent(){
    if(CURP) return CURP;
    var p = doPullCurrent();
    CURP = p;
    function clear(){ if(CURP === p) CURP = null; }
    p.then(clear, clear);
    return p;
  }
  function doPullCurrent(){
    return token().then(function(t){
      return fetch(dbUrl("/mk/current", t), {cache:"no-store"});
    }).then(function(r){
      /* 여러 반이 돌려 쓰는 태블릿은 시계가 어긋나 있곤 한다.
         응답의 Date 머리글로 서버 시계와의 차이를 재 둔다. */
      try{
        var d = Date.parse(r.headers.get("Date"));
        if(d) SRV_OFF = d - Date.now();
      }catch(e){}
      return r.json();
    }).then(function(j){
      CUR = (j && j.ms) ? {ms:Number(j.ms), g:Number(j.g) || 0, c:Number(j.c) || 0} : null;
      CUR_AT = Date.now();
      return CUR;
    })["catch"](function(){ CUR_AT = Date.now(); return CUR; });
  }

  function sendFB(batch, useBeacon){
    if(!window.fetch || !window.Promise){ Q = batch.concat(Q); return; }

    /* 떠나는 길에는 기다릴 새가 없다. 토큰과 수업이 이미 손에 있을 때만 던진다.
       (못 보낸 것은 localStorage 에 남았다가 다음에 열 때 간다) */
    if(useBeacon){
      if(!CUR || !TOK || !TOK.id || TOK.exp < Date.now()){ requeue(batch); return; }
      pushBatch(TOK.id, batch, true)["catch"](function(){});   /* 떠난 뒤라 다시 넣어 봐야 소용없다 */
      return;
    }

    var fresh = (Date.now() - CUR_AT < CUR_MS) ? Promise.resolve(CUR) : pullCurrent();
    fresh.then(function(cur){
      if(!cur) return;                       /* 수업이 열려 있지 않으면 그냥 버린다 */
      return token().then(function(t){ return pushBatch(t, batch, false); });
    })["catch"](function(){ requeue(batch); });
  }

  /* 실패하면 거절된 약속을 돌려준다 — 다시 넣을지는 부르는 쪽이 정한다 */
  function pushBatch(t, batch, keepalive){
    var lo = CUR ? CUR.ms - SRV_OFF : 0;      /* 수업 시작 시각을 이 기기 시계로 옮겨 잰다 */
    var evs = [], i, last = 0;
    for(i=0;i<batch.length;i++){
      if(batch[i].t >= lo){ evs.push(batch[i]); if(batch[i].t > last) last = batch[i].t; }
    }
    if(!evs.length) return Promise.resolve();   /* 수업 시작 전 기록은 보내지 않는다 */

    /* 기기 시계가 어긋나 있어도 되도록, 묶음의 마지막 이벤트를 기준으로 한 상대 시각만 보낸다.
       현황판이 서버 시각(st) 에 이 값을 더해 되살린다. */
    var out = [];
    for(i=0;i<evs.length;i++){
      var e = evs[i], o = {o:evs[i].t - last, k:e.k, p:e.p, v:e.v};
      if(e.d) o.d = e.d;
      if(typeof e.sc === "number") o.sc = e.sc;
      out.push(o);
    }
    var body = JSON.stringify({n:NO, sid:SID, st:{".sv":"timestamp"}, e:out});
    var url  = dbUrl("/mk/ev/" + CUR.ms, t);

    var opt = {method:"POST", cache:"no-store",
               headers:{"Content-Type":"application/json"}, body:body};
    if(keepalive) opt.keepalive = true;

    return fetch(url, opt).then(function(r){
      if(!r.ok) throw new Error("push " + r.status);
      /* 점수는 따로 한 줄 더 남긴다 — 현황판의 역대 최고가 이것만 훑는다 */
      for(var i=0;i<out.length;i++){
        if(out[i].k === "score" && typeof out[i].sc === "number"){
          fetch(dbUrl("/mk/scores", t), {
            method:"POST", cache:"no-store", keepalive:!!keepalive,
            headers:{"Content-Type":"application/json"},
            body:JSON.stringify({st:{".sv":"timestamp"}, g:CUR.g, c:CUR.c, n:NO,
                                 p:out[i].p, sc:out[i].sc, d:out[i].d || ""})
          })["catch"](function(){});
        }
      }
    });
  }

  /* ---------- 선생님이 부르면 그 콘텐츠로 옮겨 가기 (파이어베이스만) ----------
     현황판의 [📣 불러오기] 가 /mk/current/go 에 {id, href, name, t, to} 를 쓴다.
     · 실시간 연결(EventSource)로 듣는다 — 바뀌면 곧바로 안다. 끊기면 다시 잇고, 25초 신호 때도 한 번 확인한다.
     · 번호를 넣은 학생만, to 가 있으면 그 번호만 옮긴다. 같은 지시(id)는 한 번만 따른다(옮긴 뒤 다시 끌려가지 않게).
     · 10분 넘은 지시는 무시한다. 수업이 닫히면 /mk/current 가 지워지므로 지시도 함께 사라진다.
     · lock(🔒)이 켜져 있으면 잠긴 동안(최대 90분) 사이트 안의 다른 콘텐츠로 가지 못한다 —
       다른 화면이 열리면 곧바로 되돌아가고, 다른 콘텐츠로 가는 링크·목차 단추는 눌러도 안내만 뜬다.
       다른 사이트·다른 탭은 브라우저가 막을 수 없다(현황판에 주황으로 보인다). */
  var GO_KEY = "mk.go", GO_TTL = 10 * 60 * 1000, LOCK_TTL = 90 * 60 * 1000, ES = null, ES_RETRY = null, GO_BUSY = false, LOCK = null;
  function goSeen(){ try{ return localStorage.getItem(GO_KEY) || ""; }catch(e){ return ""; } }
  function goMark(id){ try{ localStorage.setItem(GO_KEY, id); }catch(e){} }
  function samePage(u){
    var a = u.pathname.replace(/\/index\.html?$/i, "/"), b = location.pathname.replace(/\/index\.html?$/i, "/");
    return a === b && (u.search || "") === (location.search || "");
  }
  function goName(g){ return String((g && g.name) || "다음 활동").replace(/[<>&]/g, ""); }
  function handleGo(g){
    LOCK = null;
    if(!g || !g.id || !g.href || !NO || !BASE || GO_BUSY) return;
    var now = Date.now() + SRV_OFF, age = g.t ? now - Number(g.t) : 0;
    var to = g.to;
    if(to && typeof to === "object"){ var arr = [], k; for(k in to) arr.push(Number(to[k])); if(arr.length && arr.indexOf(NO) < 0) return; }
    var url; try{ url = new URL(g.href, BASE); }catch(e){ return; }
    if(url.origin !== location.origin){ goMark(g.id); return; }
    var locked = !!g.lock && age < LOCK_TTL;
    if(locked) LOCK = {url:url, name:goName(g)};
    if(!locked && (goSeen() === g.id || age > GO_TTL)) return;   /* 잠금이 아니면 같은 지시는 한 번만 */
    var first = goSeen() !== g.id;
    goMark(g.id);
    if(samePage(url)) return;
    GO_BUSY = true;
    push(first ? "go" : "lock", String(g.name || g.href).slice(0, 60), true);
    if(!first){   /* 잠긴 중에 다른 화면을 열었다 — 곧바로 되돌린다 */
      lockToast("🔒 지금은 <b>" + goName(g) + "</b>만 할 수 있어요. 되돌아갑니다.");
      setTimeout(function(){ flush(true); location.replace(url.href); }, 1200);
      return;
    }
    var back = document.createElement("div");
    back.className = "mk-track-back mk-go";
    back.innerHTML = '<div class="mk-track-box mk-go-box"><div class="mk-go-ic">📣</div><h3>선생님이 불러요</h3>' +
      '<p><b>' + String(g.name || "다음 활동").replace(/[<>&]/g, "") + '</b>(으)로 이동합니다.</p>' +
      '<div class="mk-go-n" id="mkGoN">3</div><div class="mk-track-btns"><button type="button" class="go" id="mkGoNow">지금 이동</button></div></div>';
    document.body.appendChild(back);
    var left = 3, go = function(){ flush(true); location.assign(url.href); };
    back.querySelector("#mkGoNow").onclick = go;
    var iv = setInterval(function(){ left--; var e = back.querySelector("#mkGoN"); if(e) e.textContent = String(Math.max(left, 0)); if(left <= 0){ clearInterval(iv); go(); } }, 1000);
  }
  function lockToast(html){
    var t = document.querySelector(".mk-lock-toast");
    if(!t){ t = document.createElement("div"); t.className = "mk-lock-toast"; document.body.appendChild(t); }
    t.innerHTML = html; t.classList.add("on"); clearTimeout(t._h); t._h = setTimeout(function(){ t.classList.remove("on"); }, 2600);
  }
  /* 잠긴 동안 다른 콘텐츠로 가는 링크·목차 단추를 누르면 막고 안내한다(잠긴 콘텐츠로 가는 링크는 둔다) */
  document.addEventListener("click", function(ev){
    if(!LOCK) return;
    var a = ev.target && ev.target.closest && ev.target.closest("a[href]");
    if(!a) return;
    var u; try{ u = new URL(a.getAttribute("href"), location.href); }catch(e){ return; }
    if(u.origin !== location.origin) return;
    var same = function(x, y){ return x.pathname.replace(/\/index\.html?$/i, "/") === y.pathname.replace(/\/index\.html?$/i, "/") && (x.search || "") === (y.search || ""); };
    if(same(u, LOCK.url) || (u.pathname === location.pathname && u.search === location.search)) return;
    ev.preventDefault(); ev.stopPropagation();
    lockToast("🔒 선생님이 잠가 두었어요. 지금은 <b>" + LOCK.name + "</b>만 할 수 있어요.");
  }, true);
  function pullGo(){
    if(!FIRE || !NO) return;
    token().then(function(t){ return fetch(dbUrl("/mk/current/go", t), {cache:"no-store"}); })
      .then(function(r){ return r.json(); }).then(handleGo)["catch"](function(){});
  }
  function listenGo(){
    if(!FIRE || !NO || !window.EventSource || ES) return;
    token().then(function(t){
      if(ES) return;
      ES = new EventSource(dbUrl("/mk/current/go", t));
      var onData = function(){ pullGo(); };
      ES.addEventListener("put", onData); ES.addEventListener("patch", onData);
      var again = function(){ if(ES){ try{ ES.close(); }catch(e){} ES = null; } clearTimeout(ES_RETRY); ES_RETRY = setTimeout(listenGo, 4000); };
      ES.addEventListener("auth_revoked", again); ES.addEventListener("cancel", again);
      ES.onerror = function(){ if(ES && ES.readyState === 2) again(); };
    })["catch"](function(){ clearTimeout(ES_RETRY); ES_RETRY = setTimeout(listenGo, 8000); });
  }

  /* ---------- 📸 화면 모니터 (파이어베이스만, 2026-11-05) ----------
     수업이 열려 있고 이 화면을 보고 있을 때만, SNAP_MS 마다 콘텐츠의 가장 큰 캔버스를
     가로 480px·세로 340px 안쪽의 작은 JPEG(보통 5~15KB) 로 떠서 /mk/snap/<수업>/<내 익명 uid> 에 덮어쓴다.
     · 그림·활동 탭·피드백 문구가 그대로면 보내지 않는다(전송량 아끼기). 그래서 교사 현황판의
       '화면 n초 전'은 '마지막으로 화면이 바뀐 때'다 — 오래 그대로면 멈춰 있다는 뜻.
     · 학생 화면 전체가 아니라 콘텐츠 그림판만 뜬다(화면 공유 허락·설치가 필요 없다).
     · 보내는 동안 왼쪽 아래 번호 단추 위에 작은 표시(📸)를 띄워 숨기지 않고 알린다.
     · 교사가 수업을 닫으면 /mk/snap/<수업> 이 통째로 지워진다. */
  var SNAP_MS = 5000, SNAP_W = 480, SNAP_HMAX = 340, SNAP_Q = 0.6;
  /* 콘텐츠가 head 에서 window.MK_SNAP = {ms, w, hmax, q} 를 정하면 그 값으로 보낸다(그림판: 2초·더 크게, 2026-12-18) */
  (function(o){ if(!o) return;
    if(o.ms >= 1000) SNAP_MS = o.ms; if(o.w >= 200 && o.w <= 900) SNAP_W = o.w;
    if(o.hmax >= 150 && o.hmax <= 700) SNAP_HMAX = o.hmax; if(o.q > 0.2 && o.q <= 0.9) SNAP_Q = o.q; })(window.MK_SNAP);
  var snapLast = "", snapOkAt = 0, snapBusy = false, snapPill = null, snapCv = null;
  var snapMeta = "", snapSentAt = 0, snapActAt = 0;
  var snapSoon = 0;   /* 스스로 도는 3D 그림은 손대지 않으면 20초에 한 번만 */
  function uidOf(t){
    try{
      var p = t.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
      while(p.length % 4) p += "=";
      var j = JSON.parse(decodeURIComponent(escape(atob(p))));
      return j.user_id || j.sub || null;
    }catch(e){ return null; }
  }
  function bigCanvas(){
    var cs = document.querySelectorAll("canvas"), best = null, area = 0;
    for(var i=0;i<cs.length;i++){
      var c = cs[i], r = c.getBoundingClientRect();
      if(!c.width || !c.height || r.width < 60 || r.height < 60) continue;
      if(c.closest && c.closest(".mk-track-back")) continue;
      var a = r.width * r.height;
      if(a > area){ area = a; best = c; }
    }
    return best;
  }
  function snapText(sel){
    var el = document.querySelector(sel);
    return el ? String(el.textContent || "").replace(/\s+/g, " ").trim() : "";
  }
  function lastFb(){
    /* 보이는 피드백 칸 가운데 마지막 것(활동 탭마다 칸이 따로 있으므로 숨은 탭 것은 뺀다) */
    var fs = document.querySelectorAll(".fb, .mk-fb"), t = "";
    for(var i=0;i<fs.length;i++){ if(fs[i].offsetParent !== null){ var x = String(fs[i].textContent || "").replace(/\s+/g, " ").trim(); if(x) t = x; } }
    return t.slice(0, 118);
  }
  function paintSnapPill(){
    var on = Date.now() - snapOkAt < 25000;
    if(!snapPill){
      if(!on) return;
      snapPill = document.createElement("div");
      snapPill.className = "mk-snap-pill";
      snapPill.textContent = "📸 선생님이 이 화면을 볼 수 있어요";
      document.body.appendChild(snapPill);
    }
    snapPill.style.display = on ? "" : "none";
  }
  function snapTick(force){
    paintSnapPill();
    if(!FIRE || !NO || snapBusy || (!visible() && force !== true) || document.querySelector(".mk-track-back")) return;
    if(Date.now() - CUR_AT > CUR_MS){ pullCurrent(); return; }      /* 수업이 열렸는지 먼저 알아 둔다 */
    if(!CUR) return;
    var c = bigCanvas();
    if(!c) return;
    var w = SNAP_W, h = Math.round(SNAP_W * c.height / c.width);
    if(h > SNAP_HMAX){ h = SNAP_HMAX; w = Math.round(SNAP_HMAX * c.width / c.height); }
    var img;
    try{
      snapCv = snapCv || document.createElement("canvas");
      snapCv.width = w; snapCv.height = h;
      var x = snapCv.getContext("2d");
      x.fillStyle = "#fff"; x.fillRect(0, 0, w, h);
      x.drawImage(c, 0, 0, w, h);
      img = snapCv.toDataURL("image/jpeg", SNAP_Q);
      /* 너무 크면(규칙: 9만 자 미만) 화질을 낮춰 다시 뜬다 */
      for(var qq = SNAP_Q - 0.15; img && img.length > 88000 && qq >= 0.25; qq -= 0.15) img = snapCv.toDataURL("image/jpeg", qq);
    }catch(e){ return; }
    if(!img || img.length > 88000) return;
    var tab = snapText("header nav button.on, nav button.on, [data-tab].on").slice(0, 58);
    var fb = lastFb();
    var sig = PAGE + "|" + tab + "|" + fb + "|" + img;
    if(sig === snapLast){ if(Date.now() - snapOkAt < 20000) return; }   /* 그대로면 보내지 않는다(표시만 20초마다 확인) */
    var meta = PAGE + "|" + tab + "|" + fb;
    /* 그림만 바뀌었고 그동안 학생 손길이 없으면(스스로 도는 3D 등) 20초에 한 번만 보낸다 */
    if(force !== true && sig !== snapLast && snapLast && meta === snapMeta && snapActAt < snapSentAt && Date.now() - snapSentAt < 20000) return;
    var ms = CUR.ms;
    snapBusy = true;
    token().then(function(t){
      var uid = uidOf(t);
      if(!uid) throw new Error("uid");
      if(sig === snapLast){ snapOkAt = Date.now(); return; }            /* 표시만 이어 간다 */
      return fetch(dbUrl("/mk/snap/" + ms + "/" + uid, t), {
        method:"PUT", cache:"no-store", headers:{"Content-Type":"application/json"}, keepalive: force === true && img.length < 60000,
        body:JSON.stringify({n:NO, p:PAGE.slice(0, 40), ti:String(document.title || "").slice(0, 58), tab:tab, fb:fb,
                             img:img, w:w, h:h, st:{".sv":"timestamp"}})
      }).then(function(r){
        if(r.ok){ snapLast = sig; snapOkAt = snapSentAt = Date.now(); snapMeta = meta; }
        else if(r.status === 401 || r.status === 403){ CUR_AT = 0; }       /* 수업이 바뀌었을 수 있다 — 다시 확인 */
      });
    })["catch"](function(){}).then(function(){ snapBusy = false; paintSnapPill(); });
  }
  function startSnap(){
    if(!FIRE) return;
    ["pointerdown","pointermove","keydown","wheel","input"].forEach(function(t){
      document.addEventListener(t, function(e){ if(t !== "pointermove" || e.buttons) snapActAt = Date.now(); }, {capture:true, passive:true});
    });
    setTimeout(snapTick, 2500);
    setInterval(snapTick, SNAP_MS);
    /* 탭을 떠날 때(같은 컴퓨터에서 현황판으로 넘어갈 때 등) 마지막 그림을 한 번 더 보낸다 */
    document.addEventListener("visibilitychange", function(){ if(visible()) setTimeout(snapTick, 600); else { snapBusy = false; snapTick(true); } });
  }

  /* ---------- 화면 구석의 번호 단추 ---------- */
  var badge;
  function paintBadge(){
    if(!badge) return;
    badge.innerHTML = NO
      ? '<b>' + NO + '번</b><span>바꾸기</span>'
      : '<b>번호 입력</b><span>눌러 주세요</span>';
    badge.className = "mk-track-badge" + (NO ? "" : " off");
    badge.title = NO ? "내 번호 바꾸기" : "번호를 입력해 주세요";
  }
  function makeBadge(){
    badge = document.createElement("button");
    badge.type = "button";
    badge.onclick = function(){ askNo(true); };
    document.body.appendChild(badge);
    paintBadge();
  }

  /* ---------- 번호 입력 ---------- */
  function askNo(manual){
    if(document.querySelector(".mk-track-back")) return;
    var back = document.createElement("div");
    back.className = "mk-track-back";
    back.innerHTML =
      '<div class="mk-track-box">' +
        '<h3>' + (manual ? "번호 바꾸기" : "내 번호를 눌러 주세요") + '</h3>' +
        '<p>학습 기록을 남기기 위해 <b>출석 번호</b>만 받습니다.<br>이름·반은 받지 않습니다.</p>' +
        '<div class="mk-track-pad" id="mkPad"></div>' +
        '<div class="mk-track-manual">' +
          '<label>직접 입력<input type="number" id="mkN" min="1" max="' + MAX_NO + '" inputmode="numeric"></label>' +
        '</div>' +
        '<div class="mk-track-err" id="mkErr"></div>' +
        '<div class="mk-track-btns">' +
          (manual ? '<button type="button" class="ghost" id="mkCancel">취소</button>' : "") +
          '<button type="button" class="go" id="mkOk">시작하기</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(back);

    var n = back.querySelector("#mkN");
    var pad = back.querySelector("#mkPad");

    /* 태블릿에서 키보드를 안 띄우고 바로 고르도록 1~35 번호판을 깐다 */
    var padHtml = "";
    for(var i=1;i<=35;i++) padHtml += '<button type="button" data-n="' + i + '">' + i + '</button>';
    pad.innerHTML = padHtml;
    function markPad(){
      var bs = pad.querySelectorAll("button");
      for(var k=0;k<bs.length;k++){
        bs[k].className = (Number(bs[k].getAttribute("data-n")) === Number(n.value)) ? "on" : "";
      }
    }
    pad.addEventListener("click", function(ev){
      var b = ev.target.closest("button[data-n]");
      if(!b) return;
      n.value = b.getAttribute("data-n");
      markPad();
      ok();                                    /* 한 번 누르면 바로 시작 */
    });

    if(NO) n.value = NO;
    markPad();
    n.oninput = markPad;

    function close(){ back.remove(); }
    function ok(){
      var v = Number(n.value);
      if(!(v >= 1 && v <= MAX_NO)){
        back.querySelector("#mkErr").textContent = "번호는 1~" + MAX_NO + " 사이로 입력해 주세요.";
        return;
      }
      var changed = (v !== NO);
      NO = v;
      keepNo();
      paintBadge();
      close();
      if(changed){ SID = Math.random().toString(36).slice(2, 10); snapLast = ""; }   /* 사람이 바뀌면 새 세션, 화면도 새 번호로 다시 보낸다 */
      push("open", document.title, true);
      listenGo(); pullGo();
    }
    back.querySelector("#mkOk").onclick = ok;
    if(manual) back.querySelector("#mkCancel").onclick = close;
    back.addEventListener("keydown", function(e){
      if(e.key === "Enter") ok();
      else if(e.key === "Escape" && manual) close();
    });
  }

  /* ---------- 진행 신호 자동 감지 ----------
     콘텐츠들이 공통으로 쓰는 표시를 읽는다.
       · 헤더의 활동 탭 버튼을 누르면 → 활동 전환
       · 정답·완성일 때 붙는 .ok 표시가 나타나면 → 잘함 신호            */
  var lastOk = 0, lastScoreFlush = 0;
  /* ---- 잘함(ok) 기록 규칙 (2026-10-20 전체 콘텐츠 점검 뒤 정리) ----
     · 한 번 잘했을 때 배너·안내문·점수가 함께 움직이므로 OK_GAP(1.5초) 안의 것은 하나로 친다.
       (예전 2.5초는 두더지 게임처럼 빨리 맞히는 정답까지 버렸다)
     · 학생이 아직 아무것도 누르지 않았으면 세지 않는다 — 시작할 때 그려지는 표시(원래 단단한 삼각형 등)
     · 활동 탭 단추를 누른 그 순간에 다시 그려지는 표시는 세지 않는다 — 탭을 다시 열었을 뿐
     · 한 페이지에서 이미 센 문구는 다시 세지 않는다 — 성공한 채로 끌기·다시 그리기·다시 하기.
       새 문제의 정답은 문구(숫자)가 달라 세지고, 같은 문구여도 MKSCORE 로 점수가 오르면 점수 통로가 센다.
     · 콘텐츠가 칸에 again class 를 붙이면 세지 않는다(같은 문제를 다시 성공해 화면만 다시 그릴 때). */
  var OK_GAP = 1500, touched = false, tabNow = false, seenOk = {};
  function okPush(text, force){
    var now = Date.now();
    if(!force && now - lastOk < OK_GAP) return false;
    lastOk = now;
    push("ok", text);
    return true;
  }
  /* 화면 글을 교사가 읽기 좋게: 분수(.frac) → 위/아래, 칸 사이 띄어쓰기, 윗줄 글꼴 글자(Ó) 빼기 */
  function okText(el){
    var c = el.cloneNode(true);
    var fr = c.querySelectorAll(".frac");
    for(var i=0;i<fr.length;i++){
      var t = fr[i].querySelector(".top, .num, .n"), b = fr[i].querySelector(".bot, .den, .d");
      if(t && b) fr[i].textContent = t.textContent + "/" + b.textContent;
    }
    var bl = c.querySelectorAll("div, p, li, br, span.t");
    for(var j=0;j<bl.length;j++) bl[j].appendChild(document.createTextNode(" "));
    return (c.textContent || "").replace(/Ó/g, "").replace(/\s+/g, " ").trim().slice(0, 80);
  }
  function watchProgress(){
    document.addEventListener("pointerdown", function(){ touched = true; }, true);
    document.addEventListener("keydown", function(){ touched = true; }, true);
    document.addEventListener("click", function(ev){
      var b = ev.target && ev.target.closest && ev.target.closest("header nav button");
      if(b){ tabNow = true; setTimeout(function(){ tabNow = false; }, 0); push("tab", (b.textContent || "").trim()); }
    }, true);

    if(!window.MutationObserver) return;
    var SEL = ".fb, .mk-fb, .vd, #banner";
    /* 새로 끼워 넣은 피드백 칸은 정답이 아닌 안내 문구(예: 슬라이더 값 읽어 주기)일 수도 있어서
       칭찬·정답을 뜻하는 말이 있을 때만 센다. (대부분의 콘텐츠가 정답 칸을 innerHTML 로 새로 그린다) */
    var PRAISE = /🎉|정답|성공|완성|잘했|맞았|맞아요|맞혔|찾았|해냈|알아냈|통과|모두 만들었|모두 찾았|성공했/;
    var okNow = window.WeakSet ? new WeakSet() : null;
    var batch = 0, okBatch = -1;      /* 관찰자 한 번(= 콘텐츠의 처리 한 번)마다 1씩 */
    function count(el, needPraise){
      if(!touched || tabNow || el.classList.contains("again")) return;
      var text = okText(el);
      if(!text) return;
      if(needPraise && !PRAISE.test(text)) return;
      if(seenOk[text]) return;
      /* 같은 성공에 함께 뜬 표시(같은 처리 안에서 바뀐 것)는 센 것으로 기억하고, 바로 앞의 다른 성공 때문에
         1.5초 규칙에 걸려 버려진 문구는 기억하지 않아 나중에 다시 해내면 센다 */
      if(okPush(text)){ seenOk[text] = 1; okBatch = batch; }
      else if(okBatch === batch) seenOk[text] = 1;
    }
    new MutationObserver(function(list){
      batch++;
      for(var i=0;i<list.length;i++){
        var m = list[i];
        if(m.type === "childList"){
          for(var j=0;j<m.addedNodes.length;j++){
            var nd = m.addedNodes[j];
            if(!nd || nd.nodeType !== 1) continue;
            var found = (nd.matches && nd.matches(SEL)) ? [nd] : [];
            if(nd.querySelectorAll){ var qs = nd.querySelectorAll(SEL); for(var q=0;q<qs.length;q++) found.push(qs[q]); }
            for(var f=0;f<found.length;f++){
              if(!found[f].classList.contains("ok")) continue;
              if(okNow){ if(okNow.has(found[f])) continue; okNow.add(found[f]); }
              count(found[f], true);
            }
          }
          continue;
        }
        var el = m.target;
        if(!el || el.nodeType !== 1 || !el.matches) continue;
        if(!el.matches(SEL)) continue;
        var isOk = el.classList.contains("ok");
        if(okNow){
          if(!isOk){ okNow["delete"](el); continue; }
          if(okNow.has(el)) continue;
          okNow.add(el);
        }else if(!isOk) continue;
        count(el, false);
      }
    }).observe(document.body, {subtree:true, childList:true, attributes:true, attributeFilter:["class"]});
  }

  /* 점수가 오르는 순간(MKSCORE: 문제 맞힘·미션 성공·완성 보상)도 잘함 신호로 센다.
     화면 표시를 어떻게 그리든 빠지지 않게 하는 두 번째 통로다. 같은 순간 화면 표시로 이미 셌으면
     (관찰자가 먼저 돈다) OK_GAP 규칙으로 하나만 남는다. common.js 를 고치지 않으려고 여기서 감싼다.
     성공이 아닌 둘러보기 점수는 콘텐츠가 마지막 인자에 false 를 넘긴다: MKSCORE.once(열쇠, 3, "보기", false) */
  function okFromScore(d){
    if(!touched) return;
    setTimeout(function(){ okPush(String(d || "정답·완료").slice(0, 80)); }, 80);
  }
  function wrapScore(){
    var S = window.MKSCORE;
    if(!S || S._mkWrapped) return;
    S._mkWrapped = true;
    var q = S.quiz, a = S.add, o = S.once;
    S.quiz = function(ok, d, tell){ var r = q.apply(S, arguments); if(ok && tell !== false) okFromScore(d); return r; };
    S.add  = function(p, d, tell){ var r = a.apply(S, arguments); if((Number(p) || 0) > 0 && tell !== false) okFromScore(d); return r; };
    S.once = function(key, p, d, tell){ var before = S.total(); var r = o.apply(S, arguments); if(S.total() > before && tell !== false) okFromScore(d); return r; };
  }

  /* ---------- 스타일 ---------- */
  function styles(){
    var s = document.createElement("style");
    s.textContent =
      /* 번호 단추 : 오른쪽 위는 '← 목차'(.home-btn.float)가 쓰므로 왼쪽 아래에 둔다.
         지난 시간 번호를 못 보고 지나치던 문제 때문에 크고 진하게 만들었다. */
      ".mk-track-badge{position:fixed; left:12px; bottom:12px; z-index:99998; display:flex;" +
      "flex-direction:column; align-items:center; gap:1px; line-height:1.15;" +
      "font-family:'Pretendard','Malgun Gothic',sans-serif; padding:8px 15px; border-radius:12px;" +
      "border:1.5px solid #3e63dd; background:#eef2ffee; color:#3e63dd; cursor:pointer;" +
      "box-shadow:0 2px 10px rgba(29,36,51,.14);}" +
      ".mk-track-badge b{font-size:17px; font-weight:800;}" +
      ".mk-track-badge span{font-size:10.5px; font-weight:700; opacity:.8;}" +
      ".mk-track-badge:hover{background:#3e63dd; color:#fff;}" +
      ".mk-track-badge.off{background:#fdecec; border-color:#e5484d; color:#e5484d;}" +

      ".mk-track-back{position:fixed; inset:0; z-index:99999; background:#1d243399;" +
      "display:flex; align-items:center; justify-content:center; padding:16px;}" +
      ".mk-track-box{background:#fff; border-radius:16px; padding:22px 22px 18px; width:min(430px,94vw);" +
      "max-height:92vh; overflow:auto;" +
      "font-family:'Pretendard','Malgun Gothic',sans-serif; box-shadow:0 12px 40px rgba(0,0,0,.28);}" +
      ".mk-track-box h3{font-size:19px; font-weight:800; color:#1d2433; margin:0 0 8px;}" +
      ".mk-track-box p{font-size:13.5px; line-height:1.6; color:#68738a; margin:0 0 14px;}" +
      ".mk-track-box b{color:#1d2433;}" +

      ".mk-track-pad{display:grid; grid-template-columns:repeat(7,1fr); gap:6px;}" +
      ".mk-track-pad button{font:800 16px 'Pretendard','Malgun Gothic',sans-serif; padding:11px 0;" +
      "border:1px solid #e3e8f0; border-radius:10px; background:#f8fafd; color:#1d2433; cursor:pointer;}" +
      ".mk-track-pad button:hover{border-color:#3e63dd; color:#3e63dd;}" +
      ".mk-track-pad button.on{background:#3e63dd; border-color:#3e63dd; color:#fff;}" +

      ".mk-track-manual{margin-top:12px;}" +
      ".mk-track-manual label{font-size:12px; font-weight:700; color:#68738a; display:flex;" +
      "align-items:center; gap:9px;}" +
      ".mk-track-manual input{font:800 18px 'Pretendard','Malgun Gothic',sans-serif; text-align:center;" +
      "padding:8px 6px; border:1px solid #e3e8f0; border-radius:10px; width:90px;}" +
      ".mk-track-manual input:focus{outline:none; border-color:#3e63dd; box-shadow:0 0 0 3px #3e63dd22;}" +

      ".mk-track-err{min-height:18px; font-size:12.5px; font-weight:700; color:#e5484d; margin-top:8px;}" +
      ".mk-track-btns{display:flex; gap:8px; justify-content:flex-end; margin-top:6px;}" +
      ".mk-track-btns button{font:700 14px 'Pretendard','Malgun Gothic',sans-serif; padding:10px 18px;" +
      "border-radius:10px; border:1px solid #e3e8f0; background:#fff; color:#1d2433; cursor:pointer;}" +
      ".mk-track-btns .go{background:#3e63dd; border-color:#3e63dd; color:#fff;}" +
      ".mk-go-box{text-align:center;}" +
      ".mk-go-ic{font-size:44px; line-height:1; margin-bottom:6px;}" +
      ".mk-go-box p{font-size:16px; color:#1d2433;}" +
      ".mk-go-n{font:900 46px 'Pretendard','Malgun Gothic',sans-serif; color:#3e63dd; margin:4px 0 6px;}" +
      ".mk-go .mk-track-btns{justify-content:center;}" +
      ".mk-lock-toast{position:fixed; left:50%; top:18px; transform:translate(-50%,-140%); z-index:100000;" +
      "background:#1d2433; color:#fff; font:700 15px 'Pretendard','Malgun Gothic',sans-serif; padding:12px 20px;" +
      "border-radius:12px; box-shadow:0 8px 24px rgba(0,0,0,.3); transition:transform .25s; max-width:92vw; text-align:center;}" +
      ".mk-lock-toast.on{transform:translate(-50%,0);}" +
      ".mk-lock-toast b{color:#ffd166;}" +
      ".mk-snap-pill{position:fixed; left:12px; bottom:74px; z-index:99997; pointer-events:none;" +
      "font:700 11px/1 'Pretendard','Malgun Gothic',sans-serif; color:#3e63dd; background:#eef2ffd9;" +
      "border:1px solid #c7d3f7; padding:5px 9px; border-radius:99px; box-shadow:0 1px 4px rgba(29,36,51,.10);}" +
      "@media print{.mk-track-badge,.mk-snap-pill{display:none;}}";
    document.head.appendChild(s);
  }

  /* ---------- 시작 ---------- */
  function boot(){
    styles();
    makeBadge();
    watchProgress();
    wrapScore();
    startSnap();
    /* 번호를 이미 아는 학생만 미리 알아 둔다. 번호를 넣지 않은 브라우저까지
       익명 계정을 만들면 한 반이 같은 학교 IP 로 몰릴 때 가입 한도에 걸린다.
       번호를 넣고 나면 첫 기록을 보낼 때 알아서 확인한다. */
    if(FIRE && NO) pullCurrent();
    if(FIRE && NO){ listenGo(); pullGo(); }
    if(NO) push("open", document.title, true);
    else askNo(false);

    setInterval(function(){
      if(!NO) return;
      push("beat", "");
      flush(false);
      if(!ES || ES.readyState !== 1) pullGo();   /* 실시간 연결이 없으면 신호 때 확인 */
    }, BEAT_MS);

    document.addEventListener("visibilitychange", function(){
      if(!NO) return;
      /* 오래 덮어 두었다가 다시 켠 태블릿이면 지난 시간 번호이므로 다시 묻는다 */
      var saved = null;
      try{ saved = JSON.parse(localStorage.getItem(NO_KEY) || "null"); }catch(e){}
      if(visible() && saved && Date.now() - (Number(saved.t) || 0) > HOLD_MS){
        NO = null;
        try{ localStorage.removeItem(NO_KEY); }catch(e){}
        paintBadge();
        askNo(false);
        return;
      }
      /* 숨겨질 때는 창이 닫히는 중일 수도 있다. 보통 fetch 는 탭이 사라지면
         취소되어 'hide' 가 통째로 사라졌다 — 그래서 창을 닫아도 초록으로 남았다.
         숨길 때만 keepalive 길로 던진다. */
      var vis = visible();
      push(vis ? "show" : "hide", "");
      flush(!vis);
      /* keepalive 길은 토큰·수업이 손에 있을 때만 던지고 아니면 되돌려 넣는다.
         되돌아온 게 있으면 보통 길로 한 번 더 — 이래야 '다른 탭' 주황이
         예전처럼 곧바로 뜬다. 이미 나갔으면 Q 가 비어 있어 그냥 지나간다. */
      if(!vis) flush(false);
    });

    window.addEventListener("pagehide", function(){
      push("bye", "");
      flush(true);
      if(Q.length){ try{ localStorage.setItem(Q_KEY, JSON.stringify(Q)); }catch(e){} }
    });
  }

  if(document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();

  /* 콘텐츠에서 직접 신호를 보내고 싶을 때 : MKLOG.step("...") / MKLOG.done("...") */
  window.MKLOG = {
    step: function(d){ push("step", d); },
    done: function(d){ okPush(String(d || "완료").slice(0, 80), true); flush(false); },   /* 콘텐츠가 직접 알리는 완료는 늘 센다 */
    /* 점수가 나오는 콘텐츠는 끝났을 때 이걸 부른다 — 시트의 '점수' 탭에 쌓이고
       교사 현황판의 점수판·역대 최고에 그대로 나온다.
         MKLOG.score(120, "60초 두더지 잡기 · 정답 9개")                     */
    score: function(value, d){
      /* 누적 점수를 계속 보내므로 중간 것 몇 개는 늦게 가도 상관없다.
         6초에 한 번만 바로 보내고, 나머지는 25초 신호에 실어 보낸다(서버 부담 줄이기).
         페이지를 떠날 때 남은 것은 sendBeacon 이 마저 보낸다. */
      var t = Date.now(), now = (t - lastScoreFlush > 6000);
      if(now) lastScoreFlush = t;
      push("score", d || "", now, Number(value));
    },
    who:  function(){ return NO; },
    /* 지금 화면을 곧바로 보낸다(그림판에서 한 획을 마쳤을 때) — 0.4초 안에 여러 번 불러도 한 번만 */
    snapNow: function(){ clearTimeout(snapSoon); snapSoon = setTimeout(snapTick, 400); },
    /* 파이어베이스의 한 곳을 실시간으로 듣는다 — 바뀔 때마다 cb(값). 번호를 넣은 학생만. 끊기면 다시 잇는다.
         MKLOG.watch("/mk/share", function(v){ ... })  */
    watch: function(path, cb){
      if(!FIRE || !window.EventSource) return;
      var es = null, timer = 0;
      function get(){ token().then(function(t){ return fetch(dbUrl(path, t), {cache:"no-store"}); })
        .then(function(r){ return r.ok ? r.json() : null; }).then(function(v){ try{ cb(v); }catch(e){} })["catch"](function(){}); }
      function open(){
        if(!NO){ clearTimeout(timer); timer = setTimeout(open, 3000); return; }
        token().then(function(t){
          es = new EventSource(dbUrl(path, t));
          es.addEventListener("put", get); es.addEventListener("patch", get);
          var again = function(){ if(es){ try{ es.close(); }catch(e){} es = null; } clearTimeout(timer); timer = setTimeout(open, 4000); };
          es.addEventListener("auth_revoked", again); es.addEventListener("cancel", again);
          es.onerror = function(){ if(es && es.readyState === 2) again(); };
        })["catch"](function(){ clearTimeout(timer); timer = setTimeout(open, 8000); });
      }
      open();
    },
    ask:  function(){ askNo(true); }        /* 콘텐츠 안에서 번호 바꾸기 창 띄우기 */
  };
})();

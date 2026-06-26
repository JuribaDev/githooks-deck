/* presenter-remote.js — optional cloud phone remote for Wathba decks.
 *
 * Adds a share button (next to the "?" button). Clicking it opens a session on
 * the slide-remote service, shows a QR code, and connects a host WebSocket so a
 * phone that scans the code can drive the deck through window.PresentationRemote.
 *
 * Design guarantees:
 *  - OPT-IN: no network happens until the presenter clicks share. A deck opened
 *    offline behaves exactly as before.
 *  - OFFLINE-GRACEFUL: every network step is guarded; failures show a friendly
 *    message in the modal and never throw into the deck.
 *  - LOCAL ONLY: depends only on local PresentationRemote + local WathbaQR; the
 *    only remote endpoint is the configured service (same for every deck).
 *
 * Configure (optional) by defining `window.PRESENTER_REMOTE_CONFIG` BEFORE this
 * script loads, e.g. { serviceUrl, notesAllowed:true, autoReconnect:false }.
 */
(function () {
  'use strict';

  var CFG = Object.assign({
    serviceUrl: 'https://remote.ploy.jsa.sa', // the deployed slide-remote service
    notesAllowed: false,                       // opt-in: send speaker notes to the phone
    autoReconnect: true
  }, window.PRESENTER_REMOTE_CONFIG || {});

  var SHARE_ICON =
    '<svg viewBox="0 0 24 24" aria-hidden="true">' +
    '<circle cx="18" cy="5.2" r="2.3"/><circle cx="6" cy="12" r="2.3"/><circle cx="18" cy="18.8" r="2.3"/>' +
    '<path d="M8.1 10.9 15.9 6.5M8.1 13.1 15.9 17.5"/></svg>';

  var sess = null, ws = null, authed = false, manualClose = false;
  var reconnectTries = 0, reconnectTimer = null, stateBound = false;
  var clientId = 'host-' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

  function api() { return window.PresentationRemote; }
  function el(tag, attrs, kids) {
    var e = document.createElement(tag);
    if (attrs) for (var k in attrs) {
      if (k === 'class') e.className = attrs[k];
      else if (k === 'text') e.textContent = attrs[k];
      else if (k === 'html') e.innerHTML = attrs[k];
      else e.setAttribute(k, attrs[k]);
    }
    (kids || []).forEach(function (c) { e.appendChild(c); });
    return e;
  }

  /* ---------- modal ---------- */
  var modal, qrBox, statusEl, urlEl;
  function buildModal() {
    if (modal) return modal;
    var x = el('button', { 'class': 'pr-x', 'aria-label': 'إغلاق', text: '×' });
    x.addEventListener('click', closeModal);
    var head = el('div', { 'class': 'pr-head' }, [
      el('span', { 'class': 'pr-title', text: 'ريموت العرض · presenter remote' }), x
    ]);
    qrBox = el('div', { 'class': 'pr-qr' });
    statusEl = el('div', { 'class': 'pr-status' });
    urlEl = el('a', { 'class': 'pr-url', target: '_blank', rel: 'noopener' });
    var hint = el('div', { 'class': 'pr-hint', text: 'امسح الرمز بكاميرا جوالك للتحكّم بالعرض عن بُعد.' });
    var stop = el('button', { 'class': 'pr-disconnect', text: 'إيقاف الريموت' });
    stop.addEventListener('click', function () { teardown(true); });
    var card = el('div', { 'class': 'pr-card' }, [head, qrBox, statusEl, urlEl, hint, stop]);
    modal = el('div', { 'class': 'pr-overlay', role: 'dialog', 'aria-label': 'ريموت العرض' }, [card]);
    modal.addEventListener('click', function (e) { if (e.target === modal) closeModal(); });
    document.body.appendChild(modal);
    return modal;
  }
  function openModal() { buildModal(); modal.classList.add('on'); }
  function closeModal() { if (modal) modal.classList.remove('on'); }
  function setStatus(txt, cls) { if (statusEl) { statusEl.textContent = txt; statusEl.className = 'pr-status' + (cls ? ' ' + cls : ''); } }

  function renderQR(url) {
    if (!qrBox) return;
    qrBox.innerHTML = '';
    var svg = null;
    try { if (window.WathbaQR && WathbaQR.svg) svg = WathbaQR.svg(url, { moduleSize: 6, margin: 3 }); } catch (e) { svg = null; }
    if (svg) qrBox.innerHTML = svg;
    else qrBox.appendChild(el('div', { 'class': 'pr-noqr', text: 'افتح هذا الرابط من جوالك:' }));
    if (urlEl) { urlEl.textContent = url; urlEl.href = url; }
  }

  /* ---------- session + websocket ---------- */
  function ensureConnected() {
    if (authed && ws && ws.readyState === 1) { setStatus('متصل · امسح الرمز من جوالك للتحكّم', 'ok'); return; }
    if (!navigator.onLine) { setStatus('الريموت يحتاج اتصال إنترنت. شغّل الإنترنت ثم أعد المحاولة.', 'warn'); return; }
    if (sess && ws && ws.readyState <= 1) { setStatus('جاري الاتصال…'); return; }
    start();
  }
  function start() {
    manualClose = false; reconnectTries = 0;
    setStatus('جاري إنشاء جلسة…');
    var title = (api() ? api().getState().title : (document.title || 'عرض'));
    fetch(CFG.serviceUrl + '/api/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: title, version: 1 })
    }).then(function (r) {
      if (!r.ok) throw new Error('http ' + r.status);
      return r.json();
    }).then(function (s) {
      sess = s; renderQR(s.remoteUrl); setStatus('جاري الاتصال…'); openWS();
    }).catch(function () {
      setStatus('تعذّر الاتصال بخدمة الريموت. تأكّد من الإنترنت ثم أعد المحاولة.', 'warn');
    });
  }
  function openWS() {
    if (!sess) return;
    try { ws = new WebSocket(sess.webSocketUrl); }
    catch (e) { setStatus('تعذّر فتح الاتصال.', 'warn'); return; }
    ws.addEventListener('open', function () {
      send({ type: 'auth', role: 'host', sessionId: sess.sessionId, token: sess.hostToken, clientId: clientId, protocolVersion: 1 });
    });
    ws.addEventListener('message', onMessage);
    ws.addEventListener('close', onClose);
    ws.addEventListener('error', function () {/* close handler retries */});
  }
  function send(obj) { try { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); } catch (e) {} }

  function onMessage(ev) {
    var msg; try { msg = JSON.parse(ev.data); } catch (e) { return; }
    if (msg.type === 'ready') {
      authed = true; reconnectTries = 0;
      setStatus('متصل · امسح الرمز من جوالك للتحكّم', 'ok');
      bindState(); sendState();
    } else if (msg.type === 'command') {
      handleCommand(msg.command || {});
    } else if (msg.type === 'error') {
      if (['unauthorized', 'session_expired', 'revoked'].indexOf(msg.code) !== -1) permanentFail(msg.code);
    }
  }
  function handleCommand(c) {
    var R = api(); if (!R) return;
    switch (c.name) {
      case 'next': R.next(); break;
      case 'prev': R.prev(); break;
      case 'first': R.first(); break;
      case 'last': R.last(); break;
      case 'goto': if (typeof c.slideIndex === 'number') R.goTo(c.slideIndex); break;
      case 'blackout_toggle': R.toggleBlackout(); break;
    }
    // The resulting slide/blackout change re-sends state via the bound listener.
  }
  function sendState() {
    var R = api(); if (!R || !authed) return;
    var s = R.getState();
    var state = {
      slideIndex: s.slideIndex, slideTotal: s.slideTotal, title: s.title,
      notesAllowed: !!CFG.notesAllowed, isBlackout: s.isBlackout, version: s.version
    };
    if (CFG.notesAllowed) state.notes = s.notes || '';
    send({ type: 'state_update', state: state });
  }
  function bindState() {
    if (stateBound) return; stateBound = true;
    document.addEventListener('presentation:slidechange', function () { if (authed) sendState(); });
  }

  function onClose() {
    authed = false;
    if (manualClose) return;
    if (CFG.autoReconnect && sess && reconnectTries < 5) {
      reconnectTries++;
      setStatus('انقطع الاتصال… إعادة المحاولة (' + reconnectTries + ')');
      reconnectTimer = setTimeout(openWS, Math.min(1000 * reconnectTries, 4000));
    } else {
      setStatus('انتهى الاتصال. اضغط «إيقاف» ثم شارك من جديد.', 'warn');
    }
  }
  function permanentFail(code) {
    manualClose = true; clearTimeout(reconnectTimer); try { ws && ws.close(); } catch (e) {}
    setStatus(code === 'session_expired' ? 'انتهت صلاحية الجلسة. شارك من جديد.' : 'تم إلغاء الجلسة. شارك من جديد.', 'warn');
  }
  function teardown(revoke) {
    manualClose = true; clearTimeout(reconnectTimer);
    try { ws && ws.close(); } catch (e) {}
    if (revoke && sess) {
      try {
        fetch(CFG.serviceUrl + '/api/sessions/' + encodeURIComponent(sess.sessionId), {
          method: 'DELETE', headers: { 'authorization': 'Bearer ' + sess.hostToken }
        }).catch(function () {});
      } catch (e) {}
    }
    sess = null; authed = false;
    if (qrBox) qrBox.innerHTML = '';
    if (urlEl) { urlEl.textContent = ''; urlEl.removeAttribute('href'); }
    setStatus('تم إيقاف الريموت. اضغط زر المشاركة للبدء من جديد.');
  }

  /* ---------- share button ---------- */
  function wireButton() {
    var btn = document.getElementById('shareBtn');
    if (!btn) {
      btn = el('button', { 'class': 'shareBtn', id: 'shareBtn', type: 'button', 'aria-label': 'ريموت · مشاركة العرض', html: SHARE_ICON });
      document.body.appendChild(btn);
    } else if (!btn.innerHTML.trim()) {
      btn.innerHTML = SHARE_ICON;
    }
    btn.style.display = 'flex'; // reveal only when the remote script is present
    btn.addEventListener('click', function () { openModal(); ensureConnected(); });
  }

  function init() {
    if (!api()) return; // presentation-api.js absent → remote unavailable, deck unaffected
    try { wireButton(); } catch (e) {}
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();

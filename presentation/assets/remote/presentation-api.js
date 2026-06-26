/* presentation-api.js — a generic, reusable deck-control API for Wathba decks.
 *
 * Exposes `window.PresentationRemote` and emits a `presentation:slidechange`
 * CustomEvent on `document` whenever the active slide (or blackout) changes.
 *
 * It is DECOUPLED from the presenter engine: it observes `.slide.is-active`
 * class changes and drives navigation through `window.__deck_go` (the engine's
 * public hook). It never modifies the engine, so existing keyboard/swipe/print
 * controls and speaker notes keep working untouched. Fully local, no network.
 */
(function () {
  'use strict';
  if (window.PresentationRemote) return; // idempotent — never double-define

  var listeners = [];
  var version = 0;
  var blackoutEl = null;

  function slides() {
    return Array.prototype.slice.call(document.querySelectorAll('.slide'));
  }
  function total() { return slides().length; }
  function activeIndex() {
    var a = slides();
    for (var i = 0; i < a.length; i++) {
      if (a[i].classList.contains('is-active')) return i;
    }
    return 0;
  }
  function clamp(i) {
    var t = total();
    i = parseInt(i, 10) || 0;
    return Math.max(0, Math.min(t ? t - 1 : 0, i));
  }

  function navTo(i) {
    i = clamp(i);
    if (typeof window.__deck_go === 'function') { window.__deck_go(i); return; }
    // Fallback for decks without the engine hook: toggle is-active directly.
    slides().forEach(function (s, idx) { s.classList.toggle('is-active', idx === i); });
    fireChange();
  }

  function deckTitle() {
    var t = (document.title || '').split(/\s*[·|]\s*وثبة|\s*[·|]\s*Wathba/)[0].trim();
    return t || (document.title || '').trim() || 'عرض تقديمي';
  }
  function activeNotes() {
    var s = slides()[activeIndex()];
    return s ? (s.getAttribute('data-notes') || '') : '';
  }

  function ensureBlackout() {
    if (blackoutEl && document.body.contains(blackoutEl)) return blackoutEl;
    blackoutEl = document.createElement('div');
    blackoutEl.id = 'presentation-blackout';
    blackoutEl.setAttribute('aria-hidden', 'true');
    blackoutEl.style.cssText = 'position:fixed;inset:0;z-index:200;background:#000;display:none';
    document.body.appendChild(blackoutEl);
    return blackoutEl;
  }
  function isBlackout() { return !!(blackoutEl && blackoutEl.style.display === 'block'); }
  function toggleBlackout() {
    ensureBlackout();
    blackoutEl.style.display = isBlackout() ? 'none' : 'block';
    fireChange();
  }

  function getState() {
    return {
      slideIndex: activeIndex(),
      slideTotal: total(),
      title: deckTitle(),
      notes: activeNotes(),
      isBlackout: isBlackout(),
      version: version
    };
  }

  function fireChange() {
    version++;
    var st = getState();
    try { document.dispatchEvent(new CustomEvent('presentation:slidechange', { detail: st })); } catch (e) {}
    for (var i = 0; i < listeners.length; i++) { try { listeners[i](st); } catch (e) {} }
  }

  window.PresentationRemote = {
    next: function () { navTo(activeIndex() + 1); },
    prev: function () { navTo(activeIndex() - 1); },
    goTo: function (i) { navTo(i); },
    first: function () { navTo(0); },
    last: function () { navTo(total() - 1); },
    slideIndex: function () { return activeIndex(); },
    slideTotal: function () { return total(); },
    getState: getState,
    onSlideChange: function (cb) { if (typeof cb === 'function') listeners.push(cb); },
    toggleBlackout: toggleBlackout,
    isBlackout: isBlackout
  };

  function init() {
    ensureBlackout();
    var lastActive = activeIndex();
    // The engine flips `.is-active` synchronously within one task, so the
    // MutationObserver delivers that whole burst (remove-from-all, add-to-one)
    // as a SINGLE batched callback — by which point the final active slide is
    // set. So we just diff the active index directly. We deliberately avoid
    // requestAnimationFrame here: browsers throttle/pause rAF in backgrounded
    // tabs, which would stall the callback and break remote state sync.
    var obs = new MutationObserver(function () {
      // Skip the brief mid-transition where no slide is active (an engine that
      // removes-then-adds across two tasks); wait until a slide is set.
      if (!document.querySelector('.slide.is-active')) return;
      var a = activeIndex();
      if (a !== lastActive) { lastActive = a; fireChange(); }
    });
    slides().forEach(function (s) { obs.observe(s, { attributes: true, attributeFilter: ['class'] }); });

    // Presenter convention: "B" blacks the screen (additive — does not touch the
    // engine's existing keys). Ignored while typing in a field.
    window.addEventListener('keydown', function (e) {
      if ((e.key === 'b' || e.key === 'B') && !e.metaKey && !e.ctrlKey && !e.altKey) {
        var tag = (e.target && e.target.tagName) || '';
        if (/INPUT|TEXTAREA|SELECT/.test(tag)) return;
        toggleBlackout();
      }
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();

(function () {
  'use strict';
  var script = document.currentScript;
  var lang = script && script.dataset.homeLang === 'en' ? 'en' : 'ja';
  var endpoint = 'https://shomeikun-ai-guide.amicablecamel1.chatgpt.site/api/homepage/collect';
  var storeKey = 'shomeikun_home_visitor_v1';
  var optKey = 'shomeikun_home_analytics_disabled';
  var deniedByBrowser = navigator.doNotTrack === '1' || window.doNotTrack === '1' || navigator.globalPrivacyControl === true;
  function read(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function write(k,v) { try { localStorage.setItem(k,v); return true; } catch (e) { return false; } }
  function disabled() { return deniedByBrowser || read(optKey) === '1'; }
  var known = ['line','x','instagram','facebook','note','yay','search','youtube','tiktok','qr','direct','other'];
  function source() {
    var query = new URLSearchParams(location.search).get('utm_source');
    var normalized = (query || '').toLowerCase();
    if (normalized === 'twitter') normalized = 'x';
    if (known.includes(normalized)) return normalized;
    if (!document.referrer) return 'direct';
    try {
      var h = new URL(document.referrer).hostname.toLowerCase();
      function is(domain) { return h === domain || h.endsWith('.'+domain); }
      if (is('tennchiai.com')) return 'direct';
      if (is('line.me') || is('line-apps.com')) return 'line';
      if (is('x.com') || is('twitter.com') || is('t.co')) return 'x';
      if (is('instagram.com')) return 'instagram';
      if (is('facebook.com') || is('fb.com')) return 'facebook';
      if (is('note.com')) return 'note';
      if (is('yay.space')) return 'yay';
      if (is('youtube.com') || is('youtu.be')) return 'youtube';
      if (is('tiktok.com')) return 'tiktok';
      if (/(^|\.)google\.[a-z.]+$/.test(h) || is('bing.com') || is('search.yahoo.com') || is('search.yahoo.co.jp') || is('duckduckgo.com')) return 'search';
    } catch(e) {}
    return 'other';
  }
  var sourceKind = source();
  function id() {
    var v = read(storeKey);
    if (v && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(v)) return v;
    if (!window.crypto || typeof window.crypto.randomUUID !== 'function') return null;
    v = crypto.randomUUID();
    return write(storeKey,v) ? v : null;
  }
  function send(kind) {
    if (disabled()) return;
    var vid = id();
    if (!vid) return;
    var body = JSON.stringify({kind:kind,id:vid,lang:lang,source:sourceKind});
    // Simple cross-origin POST; no credentials, no raw referrer strings or personal identifiers.
    try { fetch(endpoint,{method:'POST',mode:'cors',credentials:'omit',keepalive:true,referrerPolicy:'no-referrer',headers:{'Content-Type':'text/plain;charset=UTF-8'},body:body}).catch(function(){}); } catch(e) {}
  }
  var button = document.getElementById('home-analytics-toggle');
  var status = document.getElementById('home-analytics-status');
  function update() {
    if (!button || !status) return;
    if (deniedByBrowser) {
      button.disabled = true;
      status.textContent = lang === 'ja' ? 'ブラウザーの設定により計測を停止しています。' : 'Measurement is disabled by your browser.';
    } else {
      button.textContent = disabled() ? (lang === 'ja' ? '計測を再開する' : 'Enable measurement') : (lang === 'ja' ? '計測を停止する' : 'Disable measurement');
      status.textContent = disabled() ? (lang === 'ja' ? 'このブラウザーで計測を停止中です。' : 'Measurement is disabled in this browser.') : '';
    }
  }
  if (button) button.addEventListener('click',function(){
    if (deniedByBrowser) return;
    var was = disabled();
    if (!write(optKey,was?'0':'1')) {
      status.textContent = lang === 'ja' ? 'ブラウザーに設定を保存できません。' : 'Your browser could not save this setting.';
      return;
    }
    update();
  });
  update();
  send('view');
  document.addEventListener('click',function(ev) {
    var el = ev.target && ev.target.closest && ev.target.closest('[data-home-action]');
    if (el && ['app','ai','community','share'].includes(el.dataset.homeAction)) send(el.dataset.homeAction);
  },true);
})();

/* Mavzuni sahifa chizilishidan OLDIN o'rnatadi ("yorug' chaqnash" bo'lmasligi uchun).
 * CSP sababli inline skript o'rniga alohida fayl, <head> ichida sinxron yuklanadi. */
(function () {
  var t = null;
  try { t = localStorage.getItem('theme'); } catch (e) { /* localStorage yopiq bo'lishi mumkin */ }
  if (t !== 'dark' && t !== 'light') {
    t = window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }
  document.documentElement.setAttribute('data-theme', t);
})();

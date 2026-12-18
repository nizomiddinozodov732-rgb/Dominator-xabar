'use strict';
/* Umumiy yordamchilar (chat va admin panel uchun).
 * Hech qayerda innerHTML ishlatilmaydi: hamma narsa createElement/textContent orqali quriladi. */
(function () {
  const SVG_NS = 'http://www.w3.org/2000/svg';

  /* Ikonkalar: Lucide uslubidagi chiziqli SVG (faqat o'zimizning qat'iy manbamiz) */
  const ICONS = {
    hash: [['path', 'M4 9h16'], ['path', 'M4 15h16'], ['path', 'M10 3 8 21'], ['path', 'M16 3l-2 18']],
    sun: [['circle', { cx: 12, cy: 12, r: 4 }], ['path', 'M12 2v2'], ['path', 'M12 20v2'], ['path', 'm4.93 4.93 1.41 1.41'], ['path', 'm17.66 17.66 1.41 1.41'], ['path', 'M2 12h2'], ['path', 'M20 12h2'], ['path', 'm6.34 17.66-1.41 1.41'], ['path', 'm19.07 4.93-1.41 1.41']],
    moon: [['path', 'M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z']],
    shield: [['path', 'M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z']],
    phone: [['path', 'M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z']],
    video: [['path', 'm16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5'], ['rect', { x: 2, y: 6, width: 14, height: 12, rx: 2 }]],
    'video-off': [['path', 'M10.66 6H14a2 2 0 0 1 2 2v2.5l5.248-3.062A.5.5 0 0 1 22 7.87v8.196'], ['path', 'M16 16a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h2'], ['path', 'm2 2 20 20']],
    mic: [['path', 'M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z'], ['path', 'M19 10v2a7 7 0 0 1-14 0v-2'], ['path', 'M12 19v3']],
    'mic-off': [['path', 'M12 19v3'], ['path', 'M15 9.34V5a3 3 0 0 0-5.68-1.33'], ['path', 'M9 9v3a3 3 0 0 0 5.12 2.12'], ['path', 'M19 10v2a7 7 0 0 1-.11 1.23'], ['path', 'M5 10v2a7 7 0 0 0 12 5'], ['path', 'm2 2 20 20']],
    paperclip: [['path', 'm21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48']],
    sticker: [['path', 'M15.5 3H5a2 2 0 0 0-2 2v14c0 1.1.9 2 2 2h14a2 2 0 0 0 2-2V8.5L15.5 3Z'], ['path', 'M15 3v6h6'], ['path', 'M8 13h.01'], ['path', 'M16 13h.01'], ['path', 'M8.5 17c1 1 2.2 1.5 3.5 1.5s2.5-.5 3.5-1.5']],
    smile: [['circle', { cx: 12, cy: 12, r: 10 }], ['path', 'M8 14s1.5 2 4 2 4-2 4-2'], ['path', 'M9 9h.01'], ['path', 'M15 9h.01']],
    send: [['path', 'm22 2-7 20-4-9-9-4Z'], ['path', 'M22 2 11 13']],
    'log-out': [['path', 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4'], ['path', 'm16 17 5-5-5-5'], ['path', 'M21 12H9']],
    menu: [['path', 'M4 6h16'], ['path', 'M4 12h16'], ['path', 'M4 18h16']],
    x: [['path', 'M18 6 6 18'], ['path', 'm6 6 12 12']],
    monitor: [['rect', { x: 2, y: 3, width: 20, height: 14, rx: 2 }], ['path', 'M8 21h8'], ['path', 'M12 17v4']],
    download: [['path', 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4'], ['path', 'm7 10 5 5 5-5'], ['path', 'M12 15V3']],
    trash: [['path', 'M3 6h18'], ['path', 'M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6'], ['path', 'M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2']],
    pencil: [['path', 'M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z']],
    plus: [['path', 'M5 12h14'], ['path', 'M12 5v14']],
    ban: [['circle', { cx: 12, cy: 12, r: 10 }], ['path', 'm4.9 4.9 14.2 14.2']],
    'volume-x': [['path', 'M11 5 6 9H2v6h4l5 4V5Z'], ['path', 'm22 9-6 6'], ['path', 'm16 9 6 6']],
    key: [['circle', { cx: 7.5, cy: 15.5, r: 5.5 }], ['path', 'm21 2-9.6 9.6'], ['path', 'm15.5 7.5 3 3L22 7l-3-3']],
    file: [['path', 'M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2Z'], ['path', 'M14 2v6h6']],
    'file-text': [['path', 'M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2Z'], ['path', 'M14 2v6h6'], ['path', 'M8 13h8'], ['path', 'M8 17h8']],
    image: [['rect', { x: 3, y: 3, width: 18, height: 18, rx: 2 }], ['circle', { cx: 9, cy: 9, r: 2 }], ['path', 'm21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21']],
    users: [['path', 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2'], ['circle', { cx: 9, cy: 7, r: 4 }], ['path', 'M22 21v-2a4 4 0 0 0-3-3.87'], ['path', 'M16 3.13a4 4 0 0 1 0 7.75']],
    chart: [['path', 'M3 3v18h18'], ['path', 'M18 17V9'], ['path', 'M13 17V5'], ['path', 'M8 17v-3']],
    message: [['path', 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z']],
    sliders: [['path', 'M4 21v-7'], ['path', 'M4 10V3'], ['path', 'M12 21v-9'], ['path', 'M12 8V3'], ['path', 'M20 21v-5'], ['path', 'M20 12V3'], ['path', 'M1 14h6'], ['path', 'M9 8h6'], ['path', 'M17 16h6']],
    'arrow-left': [['path', 'm12 19-7-7 7-7'], ['path', 'M19 12H5']],
    play: [['path', 'M6 3l14 9-14 9Z']],
    check: [['path', 'M20 6 9 17l-5-5']],
  };

  function icon(name, cls) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', 'ico' + (cls ? ' ' + cls : ''));
    svg.setAttribute('aria-hidden', 'true');
    for (const [tag, def] of ICONS[name] || []) {
      const n = document.createElementNS(SVG_NS, tag);
      if (typeof def === 'string') n.setAttribute('d', def);
      else for (const k of Object.keys(def)) n.setAttribute(k, def[k]);
      svg.appendChild(n);
    }
    return svg;
  }

  /* el('div', {class:'x', text:'..', on:{click:fn}, attrs:{...}}, child1, child2) */
  function el(tag, props, ...children) {
    const n = document.createElement(tag);
    for (const k of Object.keys(props || {})) {
      const v = props[k];
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k === 'on') for (const ev of Object.keys(v)) n.addEventListener(ev, v[ev]);
      else if (k === 'attrs') for (const a of Object.keys(v)) n.setAttribute(a, v[a]);
      else n[k] = v;
    }
    for (const c of children.flat()) {
      if (c === null || c === undefined || c === false) continue;
      n.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
    }
    return n;
  }
  const clear = (n) => { while (n.firstChild) n.removeChild(n.firstChild); return n; };

  /* So'rovlar: cookie avtomatik yuboriladi; Origin sarlavhasini brauzer o'zi qo'shadi */
  async function api(url, opts = {}) {
    const init = { method: opts.method || 'GET', credentials: 'same-origin', headers: {} };
    if (opts.json !== undefined) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(opts.json); }
    if (opts.form) init.body = opts.form;
    let res;
    try { res = await fetch(url, init); } catch (e) { const err = new Error('Server bilan aloqa yo\'q'); err.status = 0; throw err; }
    let data = null;
    try { data = await res.json(); } catch (e) { /* JSON emas */ }
    if (!res.ok) {
      const err = new Error((data && data.error) || 'Xatolik yuz berdi');
      err.status = res.status;
      throw err;
    }
    return data;
  }

  /* Kun/tun rejimi: <html data-theme>, tanlov localStorage'da */
  function currentTheme() { return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark'; }
  function themeButton() {
    const btn = el('button', { class: 'icon-btn', type: 'button', attrs: { 'aria-label': 'Kun/tun rejimini almashtirish', title: 'Kun/tun rejimi' } });
    const paint = () => { clear(btn).appendChild(icon(currentTheme() === 'dark' ? 'sun' : 'moon')); };
    btn.addEventListener('click', () => {
      const next = currentTheme() === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      try { localStorage.setItem('theme', next); } catch (e) { /* ruxsat yo'q */ }
      paint();
    });
    window.addEventListener('storage', (e) => { if (e.key === 'theme' && (e.newValue === 'dark' || e.newValue === 'light')) { document.documentElement.setAttribute('data-theme', e.newValue); paint(); } });
    paint();
    return btn;
  }

  /* Toast */
  let toastBox = null;
  function toast(text, isErr) {
    if (!toastBox) { toastBox = el('div', { class: 'toasts', attrs: { role: 'status', 'aria-live': 'polite' } }); document.body.appendChild(toastBox); }
    const t = el('div', { class: 'toast' + (isErr ? ' err' : ''), text });
    toastBox.appendChild(t);
    setTimeout(() => t.remove(), isErr ? 5000 : 3000);
  }

  /* Modal: body — tayyor element, actions — [{label, kind, onClick}] (true qaytarsa yopiladi) */
  function modal(title, body, actions) {
    return new Promise((resolve) => {
      const back = el('div', { class: 'modal-back' });
      const box = el('div', { class: 'modal', attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': title } });
      const close = (v) => { back.remove(); document.removeEventListener('keydown', onKey); resolve(v); };
      const onKey = (e) => { if (e.key === 'Escape') close(null); };
      const bar = el('div', { class: 'actions' });
      for (const a of actions) {
        const b = el('button', { class: 'btn ' + (a.kind || ''), type: 'button', text: a.label });
        b.addEventListener('click', async () => {
          if (!a.onClick) return close(a.value === undefined ? null : a.value);
          b.disabled = true;
          try { const r = await a.onClick(); if (r !== false) close(r === undefined ? true : r); } catch (e) { toast(e.message, true); }
          b.disabled = false;
        });
        bar.appendChild(b);
      }
      box.append(el('h2', { text: title }), body, bar);
      back.appendChild(box);
      back.addEventListener('mousedown', (e) => { if (e.target === back) close(null); });
      document.addEventListener('keydown', onKey);
      document.body.appendChild(back);
      const first = box.querySelector('input,textarea,select,button');
      if (first) first.focus();
    });
  }
  const confirmBox = (text, label) => modal('Tasdiqlang', el('p', { text }), [
    { label: 'Bekor qilish', value: false },
    { label: label || "O'chirish", kind: 'btn-danger', value: true },
  ]).then((v) => v === true);

  const initials = (name) => {
    const parts = String(name).trim().split(/\s+/).filter(Boolean);
    const a = (parts[0] || '?')[0] || '?';
    const b = parts.length > 1 ? parts[parts.length - 1][0] : '';
    return (a + b).toUpperCase();
  };
  const pad = (n) => String(n).padStart(2, '0');
  const fmtTime = (iso) => { const d = new Date(iso); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
  const fmtDateTime = (iso) => { if (!iso) return '—'; const d = new Date(iso); return pad(d.getDate()) + '.' + pad(d.getMonth() + 1) + '.' + d.getFullYear() + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()); };
  const fmtSize = (b) => b < 1024 ? b + ' B' : b < 1048576 ? (b / 1024).toFixed(1) + ' KB' : (b / 1048576).toFixed(1) + ' MB';

  window.X = { icon, el, clear, api, themeButton, toast, modal, confirm: confirmBox, initials, fmtTime, fmtDateTime, fmtSize };
})();

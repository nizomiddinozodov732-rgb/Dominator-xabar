'use strict';
/* Boshqaruv paneli. Foydalanuvchilar uchun faqat block/unblock, kick, mute/unmute;
 * parollar, xabarlar, stikerlar, fayllar uchun to'liq CRUD; sozlamalar o'qiladi/o'zgartiriladi;
 * audit jurnali faqat o'qiladi. Hamma matn textContent orqali chiqariladi. */
(function () {
  const { el, icon, clear, api, toast, modal, initials, fmtDateTime, fmtSize } = X;
  const root = document.getElementById('root');
  let me = null, content = null, titleEl = null, current = 'stats';

  const field = (label, input, id) => el('div', { class: 'field' }, el('label', { text: label, attrs: { for: id } }), input);
  const badge = (text, kind) => el('span', { class: 'badge' + (kind ? ' ' + kind : ''), text });
  const btn = (label, onClick, kind, ico) => el('button', { class: 'btn btn-sm ' + (kind || ''), type: 'button', on: { click: onClick } }, ico ? icon(ico, 'sm') : null, label);
  const tableOf = (heads, rows, emptyText) => {
    if (!rows.length) return el('div', { class: 'card empty', text: emptyText || "Hozircha hech narsa yo'q." });
    return el('div', { class: 'table-wrap' }, el('table', null,
      el('thead', null, el('tr', null, heads.map((h) => el('th', { text: h })))),
      el('tbody', null, rows)));
  };
  const td = (c, cls) => el('td', { class: cls || '' }, c);
  const run = async (fn, okText) => { try { await fn(); if (okText) toast(okText); return true; } catch (e) { toast(e.message, true); return false; } };

  /* ===================== STATISTIKA ===================== */
  async function tabStats(box) {
    const s = await api('/api/admin/stats');
    const card = (label, value) => el('div', { class: 'card stat' }, el('span', { class: 'mono', text: label }), el('b', { text: String(value) }));
    box.append(
      el('div', { class: 'toolbar' }, btn('Yangilash', () => show('stats'), '', null)),
      el('div', { class: 'stat-grid' },
        card('ONLAYN SESSIYALAR', s.online), card('XABARLAR', s.messages), card('FAYLLAR', s.files),
        card('FAYLLAR HAJMI', fmtSize(s.filesBytes)), card('STIKERLAR', s.stickers), card('PAROLLAR', s.passwords)));
  }

  /* ===================== ROL PAROLLARI ===================== */
  async function tabRoles(box) {
    const info = await api('/api/admin/role-passwords');
    const card = (title, note, role, minLen, extra) => {
      const pw = el('input', { class: 'input', id: 'rp_' + role, type: 'text', maxLength: 128, attrs: { autocomplete: 'off', placeholder: 'Yangi parol (kamida ' + minLen + ' belgi)' } });
      const gen = btn('Tasodifiy', () => { pw.value = randomPassword(); }, '', 'key');
      const save = btn('Saqlash', async () => {
        if (!(await X.confirm(role === 'admin' ? "Admin paroli almashtiriladi va siz tizimdan chiqasiz. Davom etilsinmi?" : "Umumiy parol almashtiriladi va shu parol bilan kirganlar uziladi. Davom etilsinmi?", 'Almashtirish'))) return;
        try {
          const r = await api('/api/admin/role-passwords/' + role, { method: 'PUT', json: { password: pw.value } });
          toast('Parol saqlandi');
          if (r.relogin) setTimeout(() => location.assign('/'), 1200); else show('roles');
        } catch (e) { toast(e.message, true); }
      }, 'btn-primary');
      return el('div', { class: 'card' }, el('h2', { text: title }), el('p', { class: 'mono', text: note }), extra || null,
        field('Yangi parol', el('div', { class: 'toolbar' }, pw, gen), 'rp_' + role), save);
    };
    box.append(
      card('Admin paroli', "SHU PAROL BILAN KIRGANLAR (SIZ HAM) QAYTA KIRISHI KERAK", 'admin', 12, null),
      el('div', { class: 'toolbar' }),
      card('Barcha oddiy foydalanuvchilar uchun umumiy parol',
        info.user ? 'HOZIR BELGILANGAN. ALMASHTIRSANGIZ, ESKI PAROL BILAN KIRGANLAR UZILADI' : 'HALI BELGILANMAGAN. BELGILANSA, HAMMA SHU PAROL + O\'Z ISMI BILAN KIRADI',
        'user', 8, info.user ? el('p', null, badge(info.user.blocked ? 'bloklangan' : 'faol', info.user.blocked ? 'danger' : '')) : null));
  }

  /* ===================== FOYDALANUVCHILAR (CRUD YO'Q) ===================== */
  async function tabUsers(box) {
    const { users } = await api('/api/admin/users');
    const act = (path, body, okText) => async () => { if (await run(() => api('/api/admin/users/' + path, { method: 'POST', json: body || {} }), okText)) show('users'); };
    const rows = users.map((u) => {
      const status = el('div', { class: 'checks' },
        badge(u.online ? 'onlayn' : 'offlayn', u.online ? '' : 'neutral'),
        u.muted ? badge('ovozsiz', 'danger') : null, u.blocked ? badge('bloklangan', 'danger') : null);
      const actions = el('td', { class: 'act' });
      if (u.self) actions.appendChild(el('span', { class: 'mono', text: 'SIZ' }));
      else {
        if (u.muted) actions.appendChild(btn('Ovozni yoqish', act(u.sid + '/unmute', null, 'Ovoz yoqildi'), '', 'volume-x'));
        else actions.appendChild(btn('Mute', async () => {
          const reason = el('input', { class: 'input', id: 'mr', maxLength: 120, attrs: { placeholder: 'Sabab (ixtiyoriy)' } });
          const ok = await modal('Ovozsiz qilish: ' + u.name, field('Sabab (foydalanuvchiga ko\'rsatiladi)', reason, 'mr'),
            [{ label: 'Bekor qilish', value: false }, { label: 'Mute', kind: 'btn-primary', value: true }]);
          if (ok) await act(u.sid + '/mute', { reason: reason.value }, 'Ovozsiz qilindi')();
        }, '', 'volume-x'));
        if (u.online) actions.appendChild(btn('Kick', async () => { if (await X.confirm(`${u.name} chatdan chiqarilsinmi?`, 'Kick')) await act(u.sid + '/kick', null, 'Chiqarib yuborildi')(); }, 'btn-danger'));
        if (u.blocked) actions.appendChild(btn('Blokdan chiqarish', act(u.sid + '/unblock', null, 'Blok olib tashlandi'), '', 'check'));
        else actions.appendChild(btn('Bloklash', async () => { if (await X.confirm(`${u.name} kirgan parol bloklansinmi? Shu parol bilan hamma uziladi.`, 'Bloklash')) await act(u.sid + '/block', null, 'Bloklandi')(); }, 'btn-danger', 'ban'));
      }
      return el('tr', null, td(u.name), td(u.role === 'admin' ? 'Admin' : 'A\'zo'), td(u.passwordLabel || '—'), td(status), td(fmtDateTime(u.createdAt)), actions);
    });
    box.append(
      el('div', { class: 'toolbar' }, btn('Yangilash', () => show('users')), el('span', { class: 'mono', text: 'FAQAT BLOKLASH, KICK VA MUTE. YARATISH/TAHRIRLASH/O\'CHIRISH YO\'Q' })),
      tableOf(['Ism', 'Rol', 'Parol izohi', 'Holat', 'Kirgan vaqt', ''], rows, "So'nggi 12 soatda kirgan foydalanuvchi yo'q."));
  }

  /* ===================== PAROLLAR (CRUD) ===================== */
  function randomPassword() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
    const a = new Uint32Array(16); crypto.getRandomValues(a);
    return Array.from(a, (n) => chars[n % chars.length]).join('');
  }
  const toLocalInput = (iso) => { if (!iso) return ''; const d = new Date(iso); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };
  const fromLocalInput = (v) => (v ? new Date(v).toISOString() : null);

  async function passwordForm(p) {
    const label = el('input', { class: 'input', id: 'pl', maxLength: 80, value: p ? p.label : '', attrs: { placeholder: 'Masalan: Aziz uchun' } });
    const role = el('select', { class: 'select', id: 'pr' }, el('option', { value: 'user', text: "Oddiy foydalanuvchi (ism so'raladi)" }), el('option', { value: 'admin', text: 'Admin' }));
    if (p) role.value = p.role;
    const pw = el('input', { class: 'input', id: 'pp', type: 'text', maxLength: 128, attrs: { autocomplete: 'off', placeholder: p ? "Bo'sh qoldirsangiz o'zgarmaydi" : 'Kamida 8 (admin uchun 12) belgi' } });
    const gen = btn('Tasodifiy', () => { pw.value = randomPassword(); }, '', 'key');
    const exp = el('input', { class: 'input', id: 'pe', type: 'datetime-local', value: p ? toLocalInput(p.expiresAt) : '' });
    const blocked = el('input', { type: 'checkbox', checked: p ? p.blocked : false });
    const body = el('div', null, field('Izoh (kimga berilgani)', label, 'pl'), field('Rol', role, 'pr'),
      field(p ? 'Yangi parol (ixtiyoriy)' : 'Parol', el('div', { class: 'toolbar' }, pw, gen), 'pp'),
      field('Amal qilish muddati (ixtiyoriy)', exp, 'pe'));
    if (p) body.appendChild(el('label', { class: 'checks' }, blocked, 'Bloklangan'));
    if (p) body.appendChild(el('p', { class: 'mono', text: "PAROL YOKI ROL O'ZGARSA, SHU PAROL BILAN KIRGAN HAMMA UZILADI" }));
    const save = await modal(p ? 'Parolni tahrirlash' : 'Yangi parol', body, [
      { label: 'Bekor qilish', value: false },
      { label: 'Saqlash', kind: 'btn-primary', onClick: async () => {
        if (p) {
          const b = { label: label.value, role: role.value, expiresAt: fromLocalInput(exp.value), blocked: blocked.checked };
          if (pw.value) b.password = pw.value;
          await api('/api/admin/passwords/' + p.id, { method: 'PUT', json: b });
        } else {
          await api('/api/admin/passwords', { method: 'POST', json: { label: label.value, role: role.value, password: pw.value, expiresAt: fromLocalInput(exp.value) } });
        }
        return true;
      } },
    ]);
    if (save === true) { toast('Saqlandi'); show('passwords'); }
  }
  async function tabPasswords(box) {
    const { passwords } = await api('/api/admin/passwords');
    const rows = passwords.map((p) => {
      const actions = el('td', { class: 'act' },
        btn('Tahrirlash', () => passwordForm(p), '', 'pencil'),
        p.self ? null : btn(p.blocked ? 'Ochish' : 'Bloklash', async () => { if (await run(() => api('/api/admin/passwords/' + p.id, { method: 'PUT', json: { blocked: !p.blocked } }), p.blocked ? 'Ochildi' : 'Bloklandi')) show('passwords'); }, p.blocked ? '' : 'btn-danger', 'ban'),
        p.self ? null : btn("O'chirish", async () => { if (await X.confirm(`"${p.label}" paroli o'chirilsinmi? Shu parol bilan kirganlar uziladi.`)) { if (await run(() => api('/api/admin/passwords/' + p.id, { method: 'DELETE' }), "O'chirildi")) show('passwords'); } }, 'btn-danger', 'trash'));
      return el('tr', null,
        td(p.label + (p.self ? ' (siz)' : '')), td(p.role === 'admin' ? 'Admin' : 'A\'zo'),
        td(badge(p.status, p.status === 'faol' ? '' : 'danger')), td(p.expiresAt ? fmtDateTime(p.expiresAt) : 'Cheksiz'),
        td(p.online.length ? p.online.map((o) => o.name).join(', ') : '—', 'wrap'), actions);
    });
    box.append(el('div', { class: 'toolbar' }, btn('Yangi parol', () => passwordForm(null), 'btn-primary', 'plus')),
      tableOf(['Izoh', 'Rol', 'Holat', 'Muddat', 'Hozir onlayn', ''], rows));
  }

  /* ===================== XABARLAR (CRUD) ===================== */
  async function tabMessages(box) {
    const text = el('textarea', { class: 'textarea', id: 'am', maxLength: 10000, attrs: { placeholder: 'Admin nomidan yangi xabar...' } });
    const tbody = el('tbody');
    let oldest = null;
    const more = btn('Oldingi xabarlar', () => load());
    more.hidden = true;
    const kindLabel = { text: 'matn', file: 'fayl', voice: 'ovoz', sticker: 'stiker' };
    async function load() {
      const r = await api('/api/admin/messages' + (oldest ? '?before=' + oldest : ''));
      for (const m of r.messages) {
        const preview = m.deleted ? "o'chirilgan" : m.kind === 'sticker' ? '[stiker]' : (m.file && !m.file.missing ? '[' + m.file.name + '] ' : '') + (m.text || '');
        const actions = el('td', { class: 'act' });
        if (!m.deleted) {
          if (m.kind === 'text' || m.text) actions.appendChild(btn('Tahrirlash', async () => {
            const t = el('textarea', { class: 'textarea', id: 'em', maxLength: 10000, value: m.text });
            const ok = await modal('Xabarni tahrirlash', field('Matn', t, 'em'), [{ label: 'Bekor qilish', value: false },
              { label: 'Saqlash', kind: 'btn-primary', onClick: async () => { await api('/api/admin/messages/' + m.id, { method: 'PUT', json: { text: t.value } }); return true; } }]);
            if (ok === true) { toast('Saqlandi'); show('messages'); }
          }, '', 'pencil'));
          actions.appendChild(btn("O'chirish", async () => { if (await X.confirm("Xabar (va biriktirilgan fayl) o'chirilsinmi?")) { if (await run(() => api('/api/admin/messages/' + m.id, { method: 'DELETE' }), "O'chirildi")) show('messages'); } }, 'btn-danger', 'trash'));
        }
        tbody.appendChild(el('tr', null, td('#' + m.id), td(m.name), td(kindLabel[m.kind] || m.kind), td(preview.slice(0, 300), 'wrap'), td(fmtDateTime(m.created_at)), actions));
      }
      if (r.messages.length) oldest = r.messages[r.messages.length - 1].id;
      more.hidden = r.messages.length < 50;
    }
    box.append(
      el('div', { class: 'card' }, field('Yangi xabar (Create)', text, 'am'),
        btn('Yuborish', async () => { if (await run(() => api('/api/admin/messages', { method: 'POST', json: { text: text.value } }), 'Yuborildi')) show('messages'); }, 'btn-primary', 'plus')),
      el('div', { class: 'toolbar' }),
      el('div', { class: 'table-wrap' }, el('table', null, el('thead', null, el('tr', null, ['ID', 'Kim', 'Tur', 'Matn', 'Vaqt', ''].map((h) => el('th', { text: h })))), tbody)),
      el('div', { class: 'toolbar' }, more));
    await load();
  }

  /* ===================== STIKERLAR (CRUD) ===================== */
  async function tabStickers(box) {
    const { stickers } = await api('/api/admin/stickers');
    const uploadForm = async () => {
      const name = el('input', { class: 'input', id: 'sn', maxLength: 80, attrs: { placeholder: 'Stiker nomi' } });
      const file = el('input', { class: 'input', id: 'sf', type: 'file', attrs: { accept: '.png,.webp,.gif,.jpg,.jpeg' } });
      const ok = await modal('Yangi stiker', el('div', null, field('Nomi', name, 'sn'), field('Rasm (png/webp/gif/jpg, 1 MB gacha)', file, 'sf')),
        [{ label: 'Bekor qilish', value: false }, { label: 'Yuklash', kind: 'btn-primary', onClick: async () => {
          if (!file.files[0]) throw new Error('Rasm tanlang');
          const fd = new FormData(); fd.append('name', name.value); fd.append('image', file.files[0]);
          await api('/api/admin/stickers', { method: 'POST', form: fd }); return true;
        } }]);
      if (ok === true) { toast('Yuklandi'); show('stickers'); }
    };
    const cards = stickers.map((s) => {
      const rep = el('input', { type: 'file', class: 'sr', tabIndex: -1, attrs: { accept: '.png,.webp,.gif,.jpg,.jpeg', 'aria-label': 'Yangi rasm' } });
      rep.addEventListener('change', async () => {
        if (!rep.files[0]) return;
        const fd = new FormData(); fd.append('image', rep.files[0]);
        if (await run(() => api('/api/admin/stickers/' + s.id + '/image', { method: 'POST', form: fd }), 'Rasm almashtirildi')) show('stickers');
      });
      return el('div', { class: 'card sticker-card' }, el('img', { src: s.url, alt: s.name }), el('b', { text: s.name }),
        el('div', { class: 'row' },
          btn('Nomi', async () => {
            const n = el('input', { class: 'input', id: 'rn', maxLength: 80, value: s.name });
            const ok = await modal('Nomini o\'zgartirish', field('Nomi', n, 'rn'), [{ label: 'Bekor qilish', value: false },
              { label: 'Saqlash', kind: 'btn-primary', onClick: async () => { await api('/api/admin/stickers/' + s.id, { method: 'PUT', json: { name: n.value } }); return true; } }]);
            if (ok === true) show('stickers');
          }, '', 'pencil'),
          btn('Rasm', () => rep.click(), '', 'image'),
          btn("O'chirish", async () => { if (await X.confirm(`"${s.name}" stikeri o'chirilsinmi?`)) { if (await run(() => api('/api/admin/stickers/' + s.id, { method: 'DELETE' }), "O'chirildi")) show('stickers'); } }, 'btn-danger', 'trash'), rep));
    });
    box.append(el('div', { class: 'toolbar' }, btn('Yangi stiker', uploadForm, 'btn-primary', 'plus')),
      cards.length ? el('div', { class: 'sticker-grid' }, cards) : el('div', { class: 'card empty', text: "Hozircha stikerlar yo'q." }));
  }

  /* ===================== YUKLANGAN FAYLLAR (CRUD) ===================== */
  async function tabFiles(box) {
    const { files } = await api('/api/admin/files');
    const up = el('input', { type: 'file', class: 'sr', tabIndex: -1, attrs: { 'aria-label': 'Yangi fayl' } });
    up.addEventListener('change', async () => {
      if (!up.files[0]) return;
      const fd = new FormData(); fd.append('file', up.files[0]);
      if (await run(() => api('/api/admin/files', { method: 'POST', form: fd }), 'Yuklandi')) show('files');
    });
    const rows = files.map((f) => {
      const rep = el('input', { type: 'file', class: 'sr', tabIndex: -1, attrs: { 'aria-label': 'Faylni almashtirish' } });
      rep.addEventListener('change', async () => {
        if (!rep.files[0]) return;
        const fd = new FormData(); fd.append('file', rep.files[0]);
        if (await run(() => api('/api/admin/files/' + f.id + '/replace', { method: 'POST', form: fd }), 'Fayl almashtirildi')) show('files');
      });
      return el('tr', null,
        td(el('a', { href: f.url, text: f.name, target: '_blank', rel: 'noopener' }), 'wrap'), td(f.mime), td(fmtSize(f.size)), td(f.uploader || '—'), td(fmtDateTime(f.createdAt)), td(f.messageId ? '#' + f.messageId : '—'),
        el('td', { class: 'act' },
          btn('Nomi', async () => {
            const n = el('input', { class: 'input', id: 'fn', maxLength: 100, value: f.name });
            const ok = await modal('Fayl nomini tahrirlash', field('Nomi (kengaytma o\'zgarmaydi)', n, 'fn'), [{ label: 'Bekor qilish', value: false },
              { label: 'Saqlash', kind: 'btn-primary', onClick: async () => { await api('/api/admin/files/' + f.id, { method: 'PUT', json: { name: n.value } }); return true; } }]);
            if (ok === true) show('files');
          }, '', 'pencil'),
          btn('Almashtirish', () => rep.click(), '', 'file'),
          btn("O'chirish", async () => { if (await X.confirm(`"${f.name}" fayli o'chirilsinmi?`)) { if (await run(() => api('/api/admin/files/' + f.id, { method: 'DELETE' }), "O'chirildi")) show('files'); } }, 'btn-danger', 'trash'), rep));
    });
    box.append(el('div', { class: 'toolbar' }, btn('Yangi fayl yuklash', () => up.click(), 'btn-primary', 'plus'), up),
      tableOf(['Nomi', 'Turi', 'Hajmi', 'Yuklagan', 'Sana', 'Xabar', ''], rows));
  }

  /* ===================== SOZLAMALAR ===================== */
  async function tabSettings(box) {
    const { settings } = await api('/api/admin/settings');
    for (const s of settings) {
      let getValue;
      let input;
      if (false) {
        input = null; getValue = null;
      } else {
        const i = el('input', { class: 'input', id: 's_' + s.key, type: s.key === 'allowed_exts' ? 'text' : 'number', value: s.value });
        input = i; getValue = () => i.value;
      }
      box.appendChild(el('div', { class: 'card' }, field(s.label, input, 's_' + s.key),
        btn('Saqlash', () => run(() => api('/api/admin/settings/' + s.key, { method: 'PUT', json: { value: getValue() } }), 'Saqlandi'), 'btn-primary')));
      box.appendChild(el('div', { class: 'toolbar' }));
    }
  }

  /* ===================== AUDIT JURNALI (faqat o'qiladi) ===================== */
  async function tabAudit(box) {
    const tbody = el('tbody');
    let last = null;
    const more = btn('Eskiroq yozuvlar', () => load());
    more.hidden = true;
    async function load() {
      const { audit } = await api('/api/admin/audit' + (last ? '?before=' + last : ''));
      for (const a of audit) tbody.appendChild(el('tr', null, td(fmtDateTime(a.ts)), td(a.actor), td(a.action), td(a.detail || '', 'wrap'), td(a.ip || '')));
      if (audit.length) last = audit[audit.length - 1].id;
      more.hidden = audit.length < 100;
    }
    box.append(el('p', { class: 'mono', text: "XAVFSIZLIK UCHUN FAQAT O'QILADI: TAHRIRLASH VA O'CHIRISH YO'Q" }),
      el('div', { class: 'table-wrap' }, el('table', null, el('thead', null, el('tr', null, ['Vaqt', 'Kim', 'Amal', 'Tafsilot', 'IP'].map((h) => el('th', { text: h })))), tbody)),
      el('div', { class: 'toolbar' }, more));
    await load();
  }

  /* ===================== MAKET ===================== */
  const TABS = [
    ['stats', 'Statistika', 'chart', tabStats], ['roles', 'Rol parollari', 'shield', tabRoles], ['users', 'Foydalanuvchilar', 'users', tabUsers],
    ['passwords', 'Parollar', 'key', tabPasswords], ['messages', 'Xabarlar', 'message', tabMessages],
    ['stickers', 'Stikerlar', 'sticker', tabStickers], ['files', 'Fayllar', 'file', tabFiles],
    ['settings', 'Sozlamalar', 'sliders', tabSettings], ['audit', 'Audit jurnali', 'file-text', tabAudit],
  ];

  async function show(key) {
    const tab = TABS.find((t) => t[0] === key) || TABS[0];
    current = tab[0];
    if (location.hash !== '#' + current) history.replaceState(null, '', '#' + current);
    titleEl.textContent = tab[1];
    document.querySelectorAll('.nav-item[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === current));
    document.getElementById('app').classList.remove('open');
    clear(content);
    try { await tab[3](content); }
    catch (e) {
      if (e.status === 401 || e.status === 403) return location.assign('/');
      content.appendChild(el('div', { class: 'card error', text: e.message }));
    }
  }

  function build() {
    clear(root);
    content = el('div', { class: 'admin-main' });
    titleEl = el('h1');
    const nav = TABS.map(([key, label, ico]) => {
      const b = el('button', { class: 'nav-item', type: 'button', on: { click: () => show(key) } }, icon(ico), label);
      b.dataset.tab = key;
      return b;
    });
    const app = el('div', { class: 'app', id: 'app' },
      el('aside', { class: 'sidebar' },
        el('div', { class: 'side-head' }, el('div', null, el('div', { class: 'logo', text: 'Xabar' }), el('span', { class: 'mono', text: 'BOSHQARUV PANELI' })), X.themeButton()),
        el('div', { class: 'side-body' },
          el('a', { class: 'nav-item', href: '/' }, icon('arrow-left'), 'Chatga o\'tish'),
          el('span', { class: 'mono side-title', text: "BO'LIMLAR" }), nav),
        el('div', { class: 'profile' },
          el('div', { class: 'profile-row' }, el('div', { class: 'avatar', text: initials(me.name) }),
            el('div', { class: 'who' }, el('b', { text: me.name }), el('span', { text: 'Admin' })),
            el('button', { class: 'icon-btn', type: 'button', attrs: { 'aria-label': 'Chiqish', title: 'Chiqish' }, on: { click: async () => { try { await api('/api/logout', { method: 'POST' }); } catch (e) { /* */ } location.assign('/'); } } }, icon('log-out'))),
          el('div', { class: 'note mono' }, icon('shield', 'sm'), 'SESSIYA HTTPONLY COOKIE'))),
      el('div', { class: 'backdrop', on: { click: () => app.classList.remove('open') } }),
      el('main', { class: 'main' },
        el('header', { class: 'topbar' },
          el('button', { class: 'icon-btn menu-btn', type: 'button', attrs: { 'aria-label': 'Menyu' }, on: { click: () => app.classList.add('open') } }, icon('menu')),
          el('div', { class: 't' }, titleEl)),
        content));
    root.appendChild(app);
  }

  async function boot() {
    try { me = await api('/api/me'); } catch (e) { return location.assign('/'); }
    if (me.role !== 'admin') return location.assign('/');
    build();
    show(location.hash.slice(1) || 'stats');
  }
  boot();
})();

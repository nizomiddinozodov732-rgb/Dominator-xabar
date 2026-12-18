'use strict';
/* Xabar — chat sahifasi: kirish, xabarlar, fayl/ovoz/stiker, onlayn ro'yxat, WebRTC qo'ng'iroqlar.
 * Foydalanuvchi matni FAQAT textContent orqali chiqariladi (X.el). */
(function () {
  const { el, icon, clear, api, toast, initials, fmtTime, fmtSize } = X;
  const root = document.getElementById('root');

  const EMOJIS = ['😀', '😄', '😁', '😂', '🤣', '😊', '😍', '😘', '😎', '🤔', '😅', '😢', '😭', '😡', '🥳', '😴', '🙌', '👍', '👎', '👏', '🙏', '💪', '👌', '✌️', '🤝', '👋', '❤️', '🧡', '💛', '💚', '💙', '💜', '🔥', '✨', '🎉', '🎂', '🎁', '🌹', '☀️', '🌙', '⭐', '🍕', '🍔', '☕', '🍉', '⚽', '🎵', '🚀', '💯', '✅', '❌', '👀', '🤗', '😇', '🤩', '😉', '🙂', '🙃', '🤯', '😱', '🥰', '😋', '🤤'];

  let me = null, cfg = null, socket = null;
  let online = [];
  const nodes = new Map();           // xabar id -> DOM tugun
  const data = new Map();            // xabar id -> oxirgi ma'lumot
  let oldest = null, hasMore = false, loadingOlder = false;
  let ui = {};                        // asosiy DOM havolalari
  const typers = new Map();           // sid -> {name, timer}
  let lastTypingSent = 0;

  /* =================== KIRISH SAHIFASI =================== */
  function showLogin(message) {
    clear(root);
    const err = el('p', { class: 'error', attrs: { role: 'alert' }, text: message || '' });
    const name = el('input', { class: 'input', id: 'name', type: 'text', maxLength: 32, attrs: { autocomplete: 'nickname', placeholder: 'Ismingiz (admin uchun shart emas)' } });
    const pw = el('input', { class: 'input', id: 'pw', type: 'password', maxLength: 128, attrs: { autocomplete: 'current-password', placeholder: 'Parol' } });
    const btn = el('button', { class: 'btn btn-primary', type: 'submit', text: 'Kirish' });
    const form = el('form', { class: 'card login-card' },
      el('div', { class: 'logo', text: 'Xabar' }),
      el('span', { class: 'mono', text: "DO'STLAR DAVRASI" }),
      el('div', { class: 'field' }, el('label', { text: 'Ism', attrs: { for: 'name' } }), name),
      el('div', { class: 'field' }, el('label', { text: 'Parol', attrs: { for: 'pw' } }), pw),
      err, btn);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.textContent = '';
      btn.disabled = true;
      try {
        const r = await api('/api/login', { method: 'POST', json: { name: name.value, password: pw.value } });
        location.assign(r.redirect || '/');
      } catch (ex) { err.textContent = ex.message; btn.disabled = false; pw.select(); }
    });
    root.appendChild(el('div', { class: 'login-wrap' }, el('div', { class: 'theme-corner' }, X.themeButton()), form));
    name.focus();
  }

  /* =================== CHAT SAHIFASI =================== */
  async function startChat() {
    cfg = await api('/api/config');
    buildLayout();
    connectSocket();
    await loadMessages();
    await loadStickers();
  }

  function buildLayout() {
    clear(root);
    ui.onlineList = el('div');
    ui.onlineTitle = el('span', { class: 'mono side-title', text: 'ONLAYN · 0' });
    const adminSection = me.role === 'admin' ? [
      el('span', { class: 'mono side-title', text: 'BOSHQARUV' }),
      el('a', { class: 'nav-item', href: '/admin' }, icon('shield'), 'Boshqaruv paneli'),
    ] : [];
    const sidebar = el('aside', { class: 'sidebar', id: 'sidebar' },
      el('div', { class: 'side-head' },
        el('div', null, el('div', { class: 'logo', text: 'Xabar' }), el('span', { class: 'mono', text: "DO'STLAR DAVRASI" })),
        X.themeButton()),
      el('div', { class: 'side-body' },
        el('span', { class: 'mono side-title', text: 'XONALAR' }),
        el('button', { class: 'room active', type: 'button', on: { click: closeMenu } }, icon('hash'), 'Umumiy chat', el('span', { class: 'badge', text: 'faol' })),
        ...adminSection,
        ui.onlineTitle, ui.onlineList),
      el('div', { class: 'profile' },
        el('div', { class: 'profile-row' },
          el('div', { class: 'avatar', text: initials(me.name) }),
          el('div', { class: 'who' }, el('b', { text: me.name }), el('span', { text: me.role === 'admin' ? 'Admin' : 'A\'zo' })),
          el('button', { class: 'icon-btn', type: 'button', attrs: { 'aria-label': 'Chiqish', title: 'Chiqish' }, on: { click: logout } }, icon('log-out'))),
        el('div', { class: 'note mono' }, icon('shield', 'sm'), 'SESSIYA HTTPONLY COOKIE')));

    ui.head = el('div');
    ui.list = el('div', { class: 'msg-list' });
    ui.messages = el('div', { class: 'messages', id: 'messages', attrs: { 'aria-live': 'polite' } }, ui.head, ui.list);
    ui.messages.addEventListener('scroll', () => { /* kerak bo'lsa avtomatik yuklash o'rnini tugma bajaradi */ });
    ui.typing = el('div', { class: 'typing' });
    ui.composerWrap = el('div', { class: 'composer-wrap' });
    ui.app = el('div', { class: 'app' },
      sidebar,
      el('div', { class: 'backdrop', on: { click: closeMenu } }),
      el('main', { class: 'main' },
        el('header', { class: 'topbar' },
          el('button', { class: 'icon-btn menu-btn', type: 'button', attrs: { 'aria-label': 'Menyu' }, on: { click: () => ui.app.classList.add('open') } }, icon('menu')),
          icon('hash', 'lg'),
          el('div', { class: 't' }, el('h1', { text: 'Umumiy chat' }), el('span', { class: 'mono', text: "REAL VAQTLI · BARCHA A'ZOLAR" })),
          el('button', { class: 'icon-btn accent', type: 'button', attrs: { 'aria-label': "Audio qo'ng'iroq", title: "Audio qo'ng'iroq" }, on: { click: () => headerCall(false) } }, icon('phone')),
          el('button', { class: 'icon-btn accent', type: 'button', attrs: { 'aria-label': "Video qo'ng'iroq", title: "Video qo'ng'iroq" }, on: { click: () => headerCall(true) } }, icon('video'))),
        ui.messages, ui.typing, ui.composerWrap));
    root.appendChild(ui.app);
    renderComposer();
    renderOnline();
  }
  const closeMenu = () => ui.app && ui.app.classList.remove('open');

  async function logout() {
    try { await api('/api/logout', { method: 'POST' }); } catch (e) { /* baribir chiqamiz */ }
    location.assign('/');
  }

  /* =================== XABARLAR =================== */
  async function loadMessages() {
    const r = await api('/api/messages');
    hasMore = r.hasMore;
    for (const m of r.messages) ui.list.appendChild(renderMessage(m));
    oldest = r.messages.length ? r.messages[0].id : null;
    renderHead();
    scrollBottom(true);
  }
  async function loadOlder() {
    if (loadingOlder || !oldest) return;
    loadingOlder = true;
    try {
      const r = await api('/api/messages?before=' + oldest);
      const prevH = ui.messages.scrollHeight;
      const frag = document.createDocumentFragment();
      for (const m of r.messages) frag.appendChild(renderMessage(m));
      ui.list.insertBefore(frag, ui.list.firstChild);
      if (r.messages.length) oldest = r.messages[0].id;
      hasMore = r.hasMore;
      renderHead();
      ui.messages.scrollTop += ui.messages.scrollHeight - prevH;
    } catch (e) { toast(e.message, true); }
    loadingOlder = false;
  }
  function renderHead() {
    clear(ui.head);
    if (hasMore) ui.head.appendChild(el('div', null, el('button', { class: 'btn btn-sm older', type: 'button', text: 'Oldingi xabarlar', on: { click: loadOlder } })));
    else ui.head.appendChild(el('div', { class: 'mono start', text: 'SUHBAT BOSHI' }));
    ui.head.style.display = 'flex'; ui.head.style.justifyContent = 'center';
  }
  const nearBottom = () => ui.messages.scrollHeight - ui.messages.scrollTop - ui.messages.clientHeight < 140;
  function scrollBottom(force) { if (force || nearBottom()) ui.messages.scrollTop = ui.messages.scrollHeight; }

  function fileBody(m) {
    const f = m.file;
    if (!f) return null;
    if (f.missing) return el('div', { class: 'bubble deleted', text: "Fayl o'chirilgan" });
    const wrap = el('div', { class: 'bubble media' });
    if (m.kind === 'voice') {
      wrap.appendChild(el('audio', { src: f.url, controls: true, preload: 'metadata' }));
    } else if (f.mime.startsWith('image/')) {
      wrap.appendChild(el('img', { class: 'pic', src: f.url, alt: f.name, loading: 'lazy', on: { click: () => lightbox(f.url, f.name) } }));
    } else if (f.mime.startsWith('video/')) {
      wrap.appendChild(el('video', { src: f.url, controls: true, preload: 'metadata', playsInline: true }));
    } else if (f.mime.startsWith('audio/')) {
      wrap.appendChild(el('audio', { src: f.url, controls: true, preload: 'metadata' }));
    } else {
      wrap.appendChild(el('a', { class: 'filelink', href: f.url, attrs: { download: f.name } }, icon('file', 'lg'),
        el('span', null, f.name, el('small', { text: fmtSize(f.size) }))));
    }
    if (m.text) wrap.appendChild(el('div', { class: 'cap', text: m.text }));
    return wrap;
  }

  function renderMessage(m) {
    const own = m.sid === me.sid;
    const row = el('div', { class: 'msg' + (own ? ' own' : '') });
    row.dataset.id = m.id;
    if (!own) row.appendChild(el('span', { class: 'who', text: m.name }));
    if (m.deleted) {
      row.appendChild(el('div', { class: 'bubble deleted', text: 'Bu xabar o\'chirilgan' }));
    } else if (m.kind === 'sticker') {
      row.appendChild(m.sticker && !m.sticker.missing
        ? el('div', { class: 'bubble sticker' }, el('img', { class: 'stk', src: m.sticker.url, alt: m.sticker.name }))
        : el('div', { class: 'bubble deleted', text: "Stiker o'chirilgan" }));
    } else if (m.kind === 'file' || m.kind === 'voice') {
      row.appendChild(fileBody(m));
    } else {
      row.appendChild(el('div', { class: 'bubble', text: m.text }));
    }
    const meta = el('div', { class: 'meta' }, el('time', { text: fmtTime(m.created_at) + (m.edited_at && !m.deleted ? ' · tahrirlangan' : '') }));
    if (own && !m.deleted) {
      meta.appendChild(el('button', { class: 'icon-btn danger del', type: 'button', attrs: { 'aria-label': "Xabarni o'chirish", title: "O'chirish" },
        on: { click: () => socket.emit('message:delete', { id: m.id }, (r) => { if (r && !r.ok) toast(r.error, true); }) } }, icon('trash', 'sm')));
    }
    row.appendChild(meta);
    nodes.set(m.id, row);
    data.set(m.id, m);
    return row;
  }
  function addMessage(m) {
    const stick = nearBottom() || m.sid === me.sid;
    ui.list.appendChild(renderMessage(m));
    if (!oldest) oldest = m.id;
    if (stick) scrollBottom(true);
  }
  function replaceMessage(m) {
    const old = nodes.get(m.id);
    if (!old) return;
    const nu = renderMessage(m);
    old.replaceWith(nu);
  }

  function lightbox(url, alt) {
    const box = el('div', { class: 'lightbox', attrs: { role: 'dialog', 'aria-label': 'Rasm' } }, el('img', { src: url, alt }));
    const close = () => { box.remove(); document.removeEventListener('keydown', esc); };
    const esc = (e) => { if (e.key === 'Escape') close(); };
    box.addEventListener('click', close);
    document.addEventListener('keydown', esc);
    document.body.appendChild(box);
  }

  /* =================== YOZISH PANELI =================== */
  let stickers = [];
  let popKind = null;
  let rec = null; // yozib olinayotgan ovoz

  async function loadStickers() { try { stickers = (await api('/api/stickers')).stickers; } catch (e) { /* jim */ } }

  function renderComposer() {
    clear(ui.composerWrap);
    popKind = null;
    if (me.muted) {
      ui.composerWrap.appendChild(el('div', { class: 'muted-banner', text: 'Siz ovozsiz qilingansiz' + (me.muteReason ? ': ' + me.muteReason : '') + '. Xabar yoza olmaysiz.' }));
      return;
    }
    if (rec) { renderRecording(); return; }
    const ta = el('textarea', { rows: 1, maxLength: cfg.maxMessageLen, attrs: { placeholder: 'Xabar yozing...', 'aria-label': 'Xabar matni' } });
    const sendBtn = el('button', { class: 'send', type: 'button', attrs: { 'aria-label': 'Yuborish' } }, icon('send'));
    const fileInput = el('input', { type: 'file', class: 'sr', tabIndex: -1, attrs: { 'aria-hidden': 'true' } });
    ui.ta = ta;

    const doSend = () => {
      const text = ta.value.trim();
      if (!text) return;
      socket.emit('message:send', { text }, (r) => { if (r && !r.ok) { toast(r.error, true); refreshMe(); } });
      ta.value = ''; autosize(); ta.focus();
    };
    const autosize = () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 140) + 'px'; };
    ta.addEventListener('input', () => {
      autosize();
      const now = Date.now();
      if (now - lastTypingSent > 2000 && ta.value) { lastTypingSent = now; socket.emit('typing'); }
    });
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); doSend(); }
    });
    sendBtn.addEventListener('click', doSend);
    fileInput.addEventListener('change', () => { if (fileInput.files[0]) uploadFile(fileInput.files[0], 'file'); fileInput.value = ''; });

    const btn = (name, label, fn) => el('button', { class: 'icon-btn', type: 'button', attrs: { 'aria-label': label, title: label }, on: { click: fn } }, icon(name));
    ui.composerWrap.append(
      el('div', { class: 'composer' },
        btn('paperclip', 'Fayl yuborish', () => fileInput.click()),
        btn('sticker', 'Stikerlar', () => togglePop('stickers')),
        btn('smile', 'Emoji', () => togglePop('emoji')),
        ta,
        btn('mic', 'Ovozli xabar', startRecording),
        sendBtn, fileInput),
      el('span', { class: 'mono hint', text: 'ENTER — YUBORISH · SHIFT+ENTER — YANGI QATOR' }));
  }

  function togglePop(kind) {
    const old = ui.composerWrap.querySelector('.pop');
    if (old) old.remove();
    if (popKind === kind) { popKind = null; return; }
    popKind = kind;
    const pop = el('div', { class: 'pop' + (kind === 'stickers' ? ' stickers' : ''), attrs: { role: 'dialog', 'aria-label': kind === 'stickers' ? 'Stikerlar' : 'Emoji' } });
    if (kind === 'emoji') {
      for (const e of EMOJIS) pop.appendChild(el('button', { type: 'button', text: e, attrs: { 'aria-label': e }, on: { click: () => { insertAtCursor(e); } } }));
    } else if (!stickers.length) {
      pop.appendChild(el('div', { class: 'empty', text: "Hozircha stikerlar yo'q. Admin yuklaydi." }));
    } else {
      for (const s of stickers) {
        pop.appendChild(el('button', { type: 'button', attrs: { 'aria-label': s.name, title: s.name }, on: { click: () => {
          socket.emit('message:send', { stickerId: s.id }, (r) => { if (r && !r.ok) toast(r.error, true); });
          togglePop(kind);
        } } }, el('img', { src: s.url, alt: s.name })));
      }
    }
    ui.composerWrap.appendChild(pop);
  }
  function insertAtCursor(text) {
    const ta = ui.ta;
    const s = ta.selectionStart, e = ta.selectionEnd;
    ta.value = ta.value.slice(0, s) + text + ta.value.slice(e);
    ta.selectionStart = ta.selectionEnd = s + text.length;
    ta.focus();
  }

  async function uploadFile(file, kind) {
    const maxMb = cfg.maxFileMb;
    if (file.size > maxMb * 1048576) return toast(`Fayl hajmi ${maxMb} MB dan oshmasligi kerak`, true);
    const fd = new FormData();
    fd.append('file', file, file.name);
    ui.typing.textContent = 'Yuklanmoqda...';
    try {
      await api('/api/upload' + (kind === 'voice' ? '?kind=voice' : ''), { method: 'POST', form: fd });
    } catch (e) { toast(e.message, true); if (e.status === 403) refreshMe(); }
    ui.typing.textContent = '';
  }

  /* --- Ovozli xabar (MediaRecorder) --- */
  async function startRecording() {
    if (!navigator.mediaDevices || !window.MediaRecorder) return toast("Ovoz yozish faqat HTTPS yoki localhost'da, yangi brauzerda ishlaydi", true);
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
    catch (e) { return toast('Mikrofonga ruxsat berilmadi', true); }
    const types = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
    const mime = types.find((t) => MediaRecorder.isTypeSupported(t)) || '';
    const mr = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const chunks = [];
    rec = { mr, stream, chunks, started: Date.now(), cancel: false, timer: null, mime: mr.mimeType || mime };
    mr.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    mr.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      clearInterval(rec.timer);
      const r = rec; rec = null; renderComposer();
      if (r.cancel || !r.chunks.length) return;
      const type = (r.mime || 'audio/webm').split(';')[0];
      const ext = type.includes('mp4') || type.includes('aac') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm';
      uploadFile(new File([new Blob(r.chunks, { type })], 'voice.' + ext, { type }), 'voice');
    };
    mr.start();
    renderComposer();
  }
  function renderRecording() {
    const t = el('span', { class: 'mono', text: '0:00' });
    rec.timer = setInterval(() => {
      const s = Math.floor((Date.now() - rec.started) / 1000);
      t.textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
      if (s >= 300) rec.mr.stop();
    }, 500);
    ui.composerWrap.append(el('div', { class: 'composer' },
      el('button', { class: 'icon-btn danger', type: 'button', attrs: { 'aria-label': 'Bekor qilish' }, on: { click: () => { rec.cancel = true; rec.mr.stop(); } } }, icon('x')),
      el('div', { class: 'recording' }, el('span', { class: 'dot' }), 'Yozilmoqda', t),
      el('button', { class: 'send', type: 'button', attrs: { 'aria-label': 'Ovozli xabarni yuborish' }, on: { click: () => rec.mr.stop() } }, icon('send'))));
  }

  async function refreshMe() {
    try { me = await api('/api/me'); renderComposer(); } catch (e) { if (e.status === 401) showLogin('Sessiya tugadi. Qayta kiring'); }
  }

  /* =================== ONLAYN RO'YXAT, YOZMOQDA =================== */
  function renderOnline() {
    if (!ui.onlineList) return;
    clear(ui.onlineList);
    ui.onlineTitle.textContent = 'ONLAYN · ' + online.length;
    if (!online.length) { ui.onlineList.appendChild(el('div', { class: 'empty', text: 'Hozircha hech kim onlayn emas.' })); return; }
    for (const u of online) {
      const self = u.sid === me.sid;
      const row = el('div', { class: 'online-item' },
        el('div', { class: 'avatar sm', text: initials(u.name) }),
        el('span', { class: 'nm' }, u.name, self ? el('span', { class: 'you', text: ' (siz)' }) : null, u.muted ? el('span', { class: 'you', text: ' · ovozsiz' }) : null));
      if (!self) {
        row.append(
          el('button', { class: 'icon-btn accent', type: 'button', attrs: { 'aria-label': u.name + " ga audio qo'ng'iroq", title: "Audio qo'ng'iroq" }, on: { click: () => startCall(u.sid, u.name, false) } }, icon('phone', 'sm')),
          el('button', { class: 'icon-btn accent', type: 'button', attrs: { 'aria-label': u.name + " ga video qo'ng'iroq", title: "Video qo'ng'iroq" }, on: { click: () => startCall(u.sid, u.name, true) } }, icon('video', 'sm')));
      }
      ui.onlineList.appendChild(row);
    }
  }
  function renderTyping() {
    const names = [...typers.values()].map((t) => t.name);
    ui.typing.textContent = names.length ? (names.length > 2 ? 'Bir nechta kishi yozmoqda...' : names.join(', ') + ' yozmoqda...') : '';
  }
  function headerCall(video) {
    const others = online.filter((u) => u.sid !== me.sid);
    if (others.length === 1) return startCall(others[0].sid, others[0].name, video);
    ui.app.classList.add('open');
    toast(others.length ? "Qo'ng'iroq uchun onlayn ro'yxatdan foydalanuvchini tanlang" : 'Hozircha hech kim onlayn emas');
  }

  /* =================== SOCKET.IO =================== */
  function connectSocket() {
    socket = io({ transports: ['websocket'] });
    socket.on('connect_error', async () => {
      try { await api('/api/me'); } catch (e) { if (e.status === 401) showLogin('Sessiya tugadi. Qayta kiring'); }
    });
    socket.on('presence', (list) => { online = list; renderOnline(); });
    socket.on('message:new', addMessage);
    socket.on('message:updated', replaceMessage);
    socket.on('message:deleted', ({ id }) => { const m = data.get(id); if (m) replaceMessage({ ...m, deleted: true, text: '', file: null, sticker: null }); });
    socket.on('typing', ({ sid, name }) => {
      const old = typers.get(sid);
      if (old) clearTimeout(old.timer);
      typers.set(sid, { name, timer: setTimeout(() => { typers.delete(sid); renderTyping(); }, 3000) });
      renderTyping();
    });
    socket.on('muted', ({ muted, reason }) => { me.muted = muted; me.muteReason = reason; renderComposer(); toast(muted ? 'Siz ovozsiz qilindingiz' : 'Ovozsizlik bekor qilindi'); });
    socket.on('kicked', ({ reason }) => { toast(reason || 'Siz chatdan chiqarildingiz', true); setTimeout(() => location.assign('/'), 1500); });
    socket.on('rate_limited', () => toast("Juda tez yozyapsiz. Biroz kuting", true));
    bindCallEvents();
  }

  /* =================== WEBRTC QO'NG'IROQ (1-ga-1) =================== */
  let cs = null; // joriy qo'ng'iroq holati
  let incoming = null;

  function bindCallEvents() {
    socket.on('call:incoming', ({ from, name, video }) => showIncoming(from, name, video));
    socket.on('call:ringing', () => setCallStatus("Jiringlayapti..."));
    socket.on('call:accepted', async ({ from }) => { if (cs && cs.peer === from) { setCallStatus('Ulanmoqda...'); await createPc(true); } });
    socket.on('call:rejected', () => { toast("Qo'ng'iroq rad etildi"); endCall(false); });
    socket.on('call:busy', () => { toast('Foydalanuvchi band'); endCall(false); });
    socket.on('call:unavailable', () => { toast('Foydalanuvchi onlayn emas'); endCall(false); });
    socket.on('call:ended', ({ from }) => {
      if (incoming && incoming.from === from) hideIncoming();
      if (cs && cs.peer === from) { toast("Qo'ng'iroq tugadi"); endCall(false); }
    });
    socket.on('call:signal', ({ from, data }) => handleSignal(from, data));
  }

  async function getMedia(video) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      toast("Kamera va mikrofon faqat HTTPS yoki localhost'da ishlaydi", true); return null;
    }
    try {
      return await navigator.mediaDevices.getUserMedia({ audio: true, video: video ? { width: { ideal: 1280 }, height: { ideal: 720 } } : false });
    } catch (e) { toast('Ruxsat berilmadi yoki qurilma topilmadi', true); return null; }
  }

  async function startCall(peer, name, video) {
    if (cs || incoming) return toast("Siz allaqachon qo'ng'iroqdasiz");
    const stream = await getMedia(video);
    if (!stream) return;
    cs = { peer, name, video, role: 'caller', local: stream, pending: [], pc: null, screen: null };
    buildCallUi();
    socket.emit('call:invite', { to: peer, video });
  }

  function showIncoming(from, name, video) {
    if (cs || incoming) return;
    const box = el('div', { class: 'card incoming', attrs: { role: 'alertdialog', 'aria-label': "Kiruvchi qo'ng'iroq" } },
      el('div', { class: 'avatar', text: initials(name) }),
      el('div', { class: 'grow' }, el('b', { text: name }), el('div', { class: 'mono', text: video ? "VIDEO QO'NG'IROQ" : "AUDIO QO'NG'IROQ" })));
    box.append(
      el('button', { class: 'round hang', type: 'button', attrs: { 'aria-label': 'Rad etish' }, on: { click: () => { socket.emit('call:reject', { to: from }); hideIncoming(); } } }, icon('phone')),
      el('button', { class: 'round on', type: 'button', attrs: { 'aria-label': 'Qabul qilish' }, on: { click: () => acceptIncoming(from, name, video) } }, icon('phone')));
    incoming = { from, name, video, box };
    document.body.appendChild(box);
  }
  function hideIncoming() { if (incoming) { incoming.box.remove(); incoming = null; } }

  async function acceptIncoming(from, name, video) {
    hideIncoming();
    const stream = await getMedia(video);
    if (!stream) { socket.emit('call:reject', { to: from }); return; }
    cs = { peer: from, name, video, role: 'callee', local: stream, pending: [], pc: null, screen: null };
    buildCallUi();
    setCallStatus('Ulanmoqda...');
    await createPc(false);
    socket.emit('call:accept', { to: from });
  }

  async function createPc(makeOffer) {
    const pc = new RTCPeerConnection({ iceServers: cfg.iceServers });
    cs.pc = pc;
    cs.local.getTracks().forEach((t) => pc.addTrack(t, cs.local));
    pc.onicecandidate = (e) => { if (e.candidate) socket.emit('call:signal', { to: cs.peer, data: { candidate: e.candidate.toJSON() } }); };
    pc.ontrack = (e) => {
      if (cs.ui.remote.srcObject !== e.streams[0]) { cs.ui.remote.srcObject = e.streams[0]; cs.ui.remote.play().catch(() => {}); }
      if (cs.video) cs.ui.info.hidden = true;
    };
    pc.onconnectionstatechange = () => {
      if (!cs) return;
      if (pc.connectionState === 'connected') setCallStatus('Ulandi');
      if (pc.connectionState === 'failed') { toast("Ulanib bo'lmadi. TURN server kerak bo'lishi mumkin", true); endCall(true); }
    };
    if (makeOffer) {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      socket.emit('call:signal', { to: cs.peer, data: { description: { type: offer.type, sdp: offer.sdp } } });
    }
  }

  async function handleSignal(from, data) {
    if (!cs || cs.peer !== from || !cs.pc) return;
    const pc = cs.pc;
    try {
      if (data.description) {
        await pc.setRemoteDescription(data.description);
        for (const c of cs.pending.splice(0)) await pc.addIceCandidate(c).catch(() => {});
        if (data.description.type === 'offer') {
          const ans = await pc.createAnswer();
          await pc.setLocalDescription(ans);
          socket.emit('call:signal', { to: from, data: { description: { type: ans.type, sdp: ans.sdp } } });
        }
      } else if (data.candidate) {
        if (pc.remoteDescription) await pc.addIceCandidate(data.candidate).catch(() => {});
        else cs.pending.push(data.candidate);
      }
    } catch (e) { toast("Qo'ng'iroqda xatolik", true); endCall(true); }
  }

  function buildCallUi() {
    const remote = el('video', { class: 'remote', autoplay: true, playsInline: true });
    const local = el('video', { class: 'local', autoplay: true, muted: true, playsInline: true });
    local.muted = true;
    local.srcObject = cs.local;
    if (!cs.video) local.hidden = true;
    const status = el('span', { class: 'mono', text: '' });
    const info = el('div', { class: 'call-info' }, el('div', { class: 'avatar', text: initials(cs.name) }), el('b', { text: cs.name }), status);
    status.style.color = '#cbd5e1';
    const micBtn = el('button', { class: 'round', type: 'button', attrs: { 'aria-label': 'Mikrofonni o\'chirish/yoqish', title: 'Mikrofon' }, on: { click: () => toggleTrack('audio', micBtn, 'mic', 'mic-off') } }, icon('mic'));
    const bar = el('div', { class: 'call-bar' }, micBtn);
    if (cs.video) {
      const camBtn = el('button', { class: 'round', type: 'button', attrs: { 'aria-label': 'Kamerani yashirish/ko\'rsatish', title: 'Kamera' }, on: { click: () => toggleTrack('video', camBtn, 'video', 'video-off') } }, icon('video'));
      const scrBtn = el('button', { class: 'round', type: 'button', attrs: { 'aria-label': 'Ekranni uzatish', title: 'Ekranni uzatish' } }, icon('monitor'));
      scrBtn.addEventListener('click', () => toggleScreen(scrBtn));
      bar.append(camBtn, scrBtn);
    }
    bar.append(el('button', { class: 'round hang', type: 'button', attrs: { 'aria-label': 'Tugatish', title: 'Tugatish' }, on: { click: () => endCall(true) } }, icon('phone')));
    const overlay = el('div', { class: 'call', attrs: { role: 'dialog', 'aria-label': "Qo'ng'iroq" } }, el('div', { class: 'call-stage' }, remote, local, info), bar);
    document.body.appendChild(overlay);
    cs.ui = { overlay, remote, local, status, info };
  }
  const setCallStatus = (t) => { if (cs && cs.ui) cs.ui.status.textContent = t; };

  function toggleTrack(kind, btn, onIcon, offIcon) {
    const track = (kind === 'video' && cs.screen ? cs.camTrack : null) || cs.local.getTracks().find((t) => t.kind === kind);
    if (!track) return;
    track.enabled = !track.enabled;
    btn.classList.toggle('off', !track.enabled);
    clear(btn).appendChild(icon(track.enabled ? onIcon : offIcon));
  }

  async function toggleScreen(btn) {
    const sender = cs.pc && cs.pc.getSenders().find((s) => s.track && s.track.kind === 'video');
    if (!sender) return;
    if (cs.screen) return stopScreen(btn);
    if (!navigator.mediaDevices.getDisplayMedia) return toast('Brauzer ekran uzatishni qo\'llamaydi', true);
    let stream;
    try { stream = await navigator.mediaDevices.getDisplayMedia({ video: true }); }
    catch (e) { return; } // foydalanuvchi bekor qildi
    cs.camTrack = sender.track;
    cs.screen = stream;
    const track = stream.getVideoTracks()[0];
    await sender.replaceTrack(track);
    cs.ui.local.srcObject = stream;
    btn.classList.add('on');
    track.onended = () => { if (cs && cs.screen) stopScreen(btn); };
  }
  async function stopScreen(btn) {
    const sender = cs.pc && cs.pc.getSenders().find((s) => s.track && s.track.kind === 'video');
    cs.screen.getTracks().forEach((t) => t.stop());
    cs.screen = null;
    if (sender && cs.camTrack) await sender.replaceTrack(cs.camTrack);
    cs.ui.local.srcObject = cs.local;
    btn.classList.remove('on');
  }

  function endCall(notify) {
    if (!cs) return;
    if (notify) socket.emit('call:end', { to: cs.peer });
    if (cs.screen) cs.screen.getTracks().forEach((t) => t.stop());
    if (cs.local) cs.local.getTracks().forEach((t) => t.stop());
    if (cs.pc) cs.pc.close();
    if (cs.ui) cs.ui.overlay.remove();
    cs = null;
  }

  /* =================== BOSHLASH =================== */
  async function boot() {
    try { me = await api('/api/me'); } catch (e) { showLogin(e.status === 401 ? '' : e.message); return; }
    try { await startChat(); } catch (e) { toast(e.message, true); }
  }
  boot();
})();

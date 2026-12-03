import { $, el, toast, qs, applyTheme, fmtClock, phaseLabel } from './ui.js';
import { Net } from './net.js';
import { AudioEngine } from './audio.js';

applyTheme();

const code = (qs('code') || qs('room') || localStorage.getItem('mafia.lastRoom') || '').toUpperCase();
if (!code) location.href = '/';
localStorage.setItem('mafia.lastRoom', code);

const tokenKey = `mafia.player.${code}`;
let token = localStorage.getItem(tokenKey) || '';
let name = localStorage.getItem('mafia.name') || '';
let state = null;
let stateAt = 0;
let net = null;
let audio = null;
let muted = false;
let joined = false;

$('#roomCode').textContent = code;
$('#joinName').value = name;

const audioEngine = new AudioEngine({
  onSend: (buf) => net?.sendBinary(buf),
  onCodec: (c) => net?.send({ t: 'audio.ready', codec: c }),
  onError: (msg) => toast(msg, 'err', 5000),
  onLevel: (seat) => {
    if (seat !== 0 && state) {
      const p = state.players.find((x) => x.seat === seat);
      if (p) p.audioActive = Date.now();
    }
  },
});
audio = audioEngine;

function playerById(id) {
  return state?.players.find((p) => p.id === id);
}

function connect() {
  net = new Net({
    onMessage: (msg) => handleMessage(msg),
    onBinary: (buf) => audio.play(buf),
    onStatus: (s) => {
      $('#connOverlay').classList.toggle('hidden', s === 'connected');
    },
    onRtt: (rtt) => updateQuality(rtt),
  });
  net.auth({ t: 'player.join', code, name, token: token || undefined });
}

function handleMessage(msg) {
  if (msg.t === 'hello') {
    joined = true;
    token = msg.token;
    localStorage.setItem(tokenKey, token);
    audio.setSeat(msg.seat || 0);
    $('#gate').classList.add('hidden');
    $('#app').classList.remove('hidden');
    net.send({ t: 'audio.ready', codec: audio.codec });
    toast('وارد شدی. صفحه را روشن نگه دار.', 'ok');
    return;
  }
  if (msg.t === 'state') {
    state = msg;
    stateAt = performance.now();
    render();
    return;
  }
  if (msg.t === 'error') {
    toast(msg.message, 'err', 4500);
    if (!joined) {
      $('#gateHint').textContent = msg.message;
      $('#enterBtn').disabled = false;
    }
    return;
  }
  if (msg.t === 'notice') {
    toast(msg.text, msg.kind === 'warn' ? 'err' : 'ok');
    return;
  }
}

function updateQuality(rtt) {
  const dot = $('#qdot');
  const text = $('#qtext');
  let cls = 'dot-green';
  let label = 'خوب';
  if (rtt > 220) {
    cls = 'dot-red';
    label = 'ضعیف';
  } else if (rtt > 110) {
    cls = 'dot-gold';
    label = 'متوسط';
  }
  dot.className = `dot ${cls}`;
  text.textContent = `${label} · ${rtt}ms`;
}

$('#enterBtn').addEventListener('click', () => {
  name = $('#joinName').value.trim();
  if (!name) return toast('نام را وارد کنید.', 'err');
  localStorage.setItem('mafia.name', name);
  $('#enterBtn').disabled = true;
  $('#gateHint').textContent = 'در حال اتصال به اتاق…';
  connect();

  audio
    .enable()
    .then(() => audio.startMic())
    .then(() => {
      $('#gateHint').textContent = 'میکروفون فعال شد.';
    })
    .catch(() => {
      $('#gateHint').textContent = 'میکروفون فعال نشد؛ می‌توانی فقط گوش کنی.';
    });
});

$('#muteBtn').addEventListener('click', () => {
  muted = !muted;
  audio.setMuted(muted);
  $('#muteBtn').textContent = muted ? '🔇' : '🎙️';
  $('#muteBtn').classList.toggle('btn-danger', muted);
  toast(muted ? 'میکروفون خودت را بستی.' : 'میکروفون باز شد.', 'ok', 1600);
});

function render() {
  if (!state) return;
  const you = state.you || {};
  const phase = state.phase;

  document.body.classList.toggle('night', phase === 'night');
  document.body.classList.toggle('day', phase !== 'night');

  $('#phaseBadge').textContent = phaseLabel(phase, state.nightStep);
  $('#phaseIcon').textContent = phase === 'night' ? '🌙' : phase === 'ended' ? '🏁' : '☀️';
  $('#phaseTitle').textContent = phaseLabel(phase, state.nightStep);
  $('#phaseSub').textContent = subtitle();

  audio.setCanSend(!!you.canSpeak && !you.muted && !muted && you.alive !== false);

  renderRole(you);
  renderPlayers();
  renderActions(you);
  renderInfo(you);
  updateTimer();
}

function subtitle() {
  const s = state;
  if (s.phase === 'lobby') return 'در انتظار شروع بازی';
  if (s.phase === 'night') return 'میکروفون‌ها بسته است؛ فقط راوی صحبت می‌کند.';
  if (s.phase === 'morning') return 'اعلام نتیجه‌ی شب';
  if (s.phase === 'day') {
    const sp = playerById(s.public.speech.speakingId);
    return sp ? `نوبت صحبت: ${sp.name}` : 'بحث روز';
  }
  if (s.phase === 'voting') return 'به ترتیب رأی بدهید';
  if (s.phase === 'defense') return 'دفاعیه‌ی کاندیداها';
  if (s.phase === 'final_vote') return 'رأی نهایی بین کاندیداها';
  if (s.phase === 'last_words') return 'حرف آخر';
  if (s.phase === 'ended') return s.winner === 'mafia' ? 'برد مافیا' : 'برد شهروندان';
  return '';
}

let roleHidden = localStorage.getItem('mafia.roleHidden') === '1';

function renderRole(you) {
  const card = $('#roleCard');
  if (!you.role) {
    card.classList.add('hidden');
    return;
  }
  card.classList.remove('hidden');

  // دکمه‌ی مخفی کردن نقش (هر بازیکن نقش خودش را می‌تواند پنهان کند)
  let hideBtn = $('#roleHideBtn');
  if (!hideBtn) {
    hideBtn = el('button', { id: 'roleHideBtn', class: 'btn-sm btn-ghost', style: 'margin-top: 8px' });
    hideBtn.addEventListener('click', () => {
      roleHidden = !roleHidden;
      localStorage.setItem('mafia.roleHidden', roleHidden ? '1' : '0');
      render();
    });
    card.append(hideBtn);
  }
  hideBtn.textContent = roleHidden ? '👁️ نمایش نقش' : '🙈 مخفی کردن نقش';

  let extra = $('#roleExtra');
  if (!extra) {
    extra = el('div', { id: 'roleExtra', class: 'stack', style: 'margin-top: 8px' });
    card.append(extra);
  }
  extra.innerHTML = '';

  if (roleHidden) {
    card.classList.remove('mafia');
    $('#roleLabel').textContent = 'نقش شما';
    $('#roleName').textContent = '••••••';
    $('#roleDesc').textContent = 'نقش شما مخفی شده است. برای دیدن، «نمایش نقش» را بزنید.';
    return;
  }

  card.classList.toggle('mafia', you.team === 'mafia');
  $('#roleName').textContent = you.roleName || '';
  $('#roleDesc').textContent = you.roleDesc || '';
  $('#roleLabel').textContent = you.team === 'mafia' ? 'نقش شما — تیم مافیا' : 'نقش شما — شهر';
  if (you.team === 'mafia' && you.teammates?.length) {
    const names = you.teammates
      .map((id) => playerById(id))
      .filter(Boolean)
      .map((p) => `${p.seat}. ${p.name}`);
    extra.append(el('div', { class: 'tiny muted', text: `هم‌تیمی‌ها: ${names.join('، ')}` }));
  }
  if (you.role === 'armored' && you.armor) {
    extra.append(el('div', { class: 'badge badge-blue', text: 'زره شما سالم است' }));
  }
  if (you.role === 'sniper') {
    extra.append(el('div', { class: `badge ${you.bullet ? 'badge-gold' : 'badge-red'}`, text: you.bullet ? 'یک تیر دارید' : 'تیر شما مصرف شده' }));
  }
  if (you.negotiated) {
    extra.append(el('div', { class: 'badge badge-red', text: 'شما مذاکره شده‌اید (مافیا حساب می‌شوید)' }));
  }
}

function renderPlayers() {
  const grid = $('#players');
  grid.innerHTML = '';
  const you = state.you || {};
  const now = Date.now();
  for (const p of state.players) {
    const cls = ['player'];
    if (p.id === you.playerId) cls.push('me');
    if (!p.alive) cls.push('dead');
    if (you.teammates?.includes(p.id) && p.id !== you.playerId) cls.push('mate');
    if (p.speaking || (p.audioActive && now - p.audioActive < 500)) cls.push('speaking');
    const node = el('div', { class: cls.join(' ') }, [
      el('span', { class: 'seat', text: String(p.seat) }),
      el('span', { class: 'mic', text: p.muted ? '🔇' : p.speaking ? '🎙️' : '' }),
      el('div', { class: 'avatar', text: (p.name || '?').slice(0, 1) }),
      el('div', { class: 'pname', text: p.name }),
      el('div', { class: 'state', text: !p.alive ? 'خارج' : p.speaking ? 'در حال صحبت' : p.connected ? 'متصل' : 'قطع' }),
    ]);
    grid.append(node);
  }
  $('#aliveCount').textContent = `${state.players.filter((p) => p.alive).length} زنده از ${state.players.length}`;
}

function actionButton(label, cls, onClick, disabled = false) {
  return el('button', { class: cls, onclick: onClick, disabled }, [label]);
}

function renderActions(you) {
  const box = $('#actions');
  box.innerHTML = '';
  const s = state;
  if (s.winner && s.phase !== 'ended') {
    box.append(el('div', { class: 'phase-banner' }, [
      el('div', { class: 'icon', text: '🏁' }),
      el('div', {}, [
        el('h3', { text: s.winner === 'mafia' ? 'برد مافیا' : 'برد شهروندان' }),
        el('div', { class: 'small muted', text: 'منتظر اعلام رسمی راوی باشید.' }),
      ]),
    ]));
    return;
  }
  if (you.alive === false) {
    box.append(el('div', { class: 'phase-banner' }, [el('div', { class: 'icon', text: '👻' }), el('div', {}, [el('h3', { text: 'شما خارج شده‌اید' }), el('div', { class: 'small muted', text: 'می‌توانید بقیه‌ی بازی را بشنوید.' })])]));
    return;
  }
  if (s.phase === 'lobby') {
    box.append(el('p', { class: 'muted small', text: 'در انتظار شروع بازی توسط راوی…' }));
    return;
  }
  if (s.phase === 'night') {
    renderNight(box, you);
    return;
  }
  if (s.phase === 'morning') {
    box.append(el('p', { class: 'muted small', text: 'صبح است. نتیجه را از راوی بشنوید.' }));
    return;
  }
  if (s.phase === 'day') {
    renderDay(box, you);
    return;
  }
  if (s.phase === 'voting') {
    renderVote(box, you, false);
    return;
  }
  if (s.phase === 'defense') {
    if (s.public.speech.spotlightId === you.playerId) {
      box.append(el('h3', { text: 'دفاعیه‌ی شما' }));
      box.append(el('p', { class: 'small muted', text: 'میکروفون شما باز است. از خودتان دفاع کنید.' }));
      box.append(actionButton('پایان دفاعیه', 'btn-primary btn-block', () => net.send({ t: 'game.action', kind: 'speech.end' })));
    } else {
      box.append(el('p', { class: 'muted small', text: 'به دفاعیه‌ها گوش کنید.' }));
      renderCandidates(box);
    }
    return;
  }
  if (s.phase === 'final_vote') {
    renderVote(box, you, true);
    return;
  }
  if (s.phase === 'last_words') {
    if (s.public.speech.spotlightId === you.playerId) {
      box.append(el('h3', { text: 'حرف آخر' }));
      box.append(el('p', { class: 'small muted', text: '۱۰ ثانیه برای صحبت دارید.' }));
    } else {
      box.append(el('p', { class: 'muted small', text: 'به حرف آخر گوش کنید.' }));
    }
    return;
  }
  if (s.phase === 'ended') {
    box.append(el('h3', { text: s.winner === 'mafia' ? 'مافیا برد' : 'شهروندان بردند' }));
    const rows = s.players.map((p) => `${p.seat}. ${p.name} — ${p.roleName || ''}`).join('\n');
    box.append(el('pre', { class: 'small', style: 'white-space: pre-wrap; color: var(--muted)', text: rows }));
    return;
  }
}

function renderNight(box, you) {
  const s = state;
  if (!you.nightTurn) {
    box.append(el('p', { class: 'muted small', text: you.canSpeak ? 'در کانال مافیا هستید؛ می‌توانید صحبت کنید.' : 'شب است؛ ساکت باشید و منتظر بمانید.' }));
    if (s.you.privateResult) renderPrivate(box, s.you.privateResult);
    return;
  }

  const alive = s.players.filter((p) => p.alive && p.id !== you.playerId);
  const mafiaIds = new Set(you.teammates || []);

  if (you.role === 'doctor') {
    box.append(el('h3', { text: 'درمان امشب' }));
    const max = s.night <= 2 ? 2 : 1;
    box.append(el('p', { class: 'small muted', text: `حداکثر ${max} نفر (خودت تا ۲ شب در کل بازی).` }));
    const selected = new Set();
    const chips = el('div', { class: 'chip-list' });
    for (const p of s.players.filter((x) => x.alive)) {
      const chip = el('button', { class: 'chip', onclick: () => {
        if (selected.has(p.id)) selected.delete(p.id);
        else if (selected.size < max) selected.add(p.id);
        chip.classList.toggle('on', selected.has(p.id));
      } }, [`${p.seat}. ${p.name}`]);
      chips.append(chip);
    }
    box.append(chips);
    box.append(actionButton('ثبت درمان', 'btn-primary btn-block', () => {
      net.send({ t: 'game.action', kind: 'night.doctor', value: { targets: [...selected] } });
      toast('ثبت شد.', 'ok');
    }));
    return;
  }

  if (you.role === 'detective') {
    box.append(el('h3', { text: 'استعلام کارآگاه' }));
    renderTargetList(box, alive, (id) => net.send({ t: 'game.action', kind: 'night.detective', value: { targetId: id } }));
    return;
  }

  if (you.role === 'sniper') {
    box.append(el('h3', { text: 'شلیک تک‌تیرانداز' }));
    if (!you.bullet) {
      box.append(el('p', { class: 'small muted', text: 'تیر شما مصرف شده است.' }));
      return;
    }
    box.append(el('p', { class: 'small muted', text: 'فقط یک تیر دارید. می‌توانید شلیک نکنید.' }));
    renderTargetList(box, alive, (id) => {
      if (!confirm('شلیک به این بازیکن؟ تیر مصرف می‌شود.')) return;
      net.send({ t: 'game.action', kind: 'night.sniper', value: { targetId: id } });
      toast('شلیک ثبت شد.', 'ok');
    });
    return;
  }

  if (you.role === 'reporter') {
    box.append(el('h3', { text: 'استعلام خبرنگار' }));
    box.append(el('p', { class: 'small muted', text: 'آیا این فرد با موفقیت مذاکره شده است؟' }));
    renderTargetList(box, alive, (id) => net.send({ t: 'game.action', kind: 'night.reporter', value: { targetId: id } }));
    return;
  }

  if (you.team === 'mafia') {
    box.append(el('h3', { text: 'جلسه‌ی مافیا' }));
    const targets = alive.filter((p) => !mafiaIds.has(p.id));
    box.append(el('p', { class: 'small muted', text: 'هدف تیر امشب را انتخاب کنید.' }));
    renderTargetList(box, targets, (id) => net.send({ t: 'game.action', kind: 'night.mafia', value: { targetId: id } }));
    if (you.role === 'negotiator') {
      box.append(el('div', { class: 'divider' }));
      box.append(el('h4', { text: 'مذاکره (یک بار در کل بازی)' }));
      box.append(el('p', { class: 'tiny muted', text: 'اگر مذاکره انتخاب شود، این شب تیر مافیا لغو می‌شود.' }));
      renderTargetList(box, targets, (id) => {
        if (!confirm('مذاکره با این بازیکن؟ سهمیه‌ی یک‌باره مصرف می‌شود.')) return;
        net.send({ t: 'game.action', kind: 'night.negotiate', value: { targetId: id } });
        toast('مذاکره ثبت شد.', 'ok');
      });
    }
    return;
  }

  box.append(el('p', { class: 'muted small', text: 'اکشن شبانه‌ای برای نقش شما نیست.' }));
}

function renderTargetList(box, players, onPick) {
  const list = el('div', { class: 'chip-list' });
  for (const p of players) {
    list.append(el('button', { class: 'chip', onclick: () => onPick(p.id) }, [`${p.seat}. ${p.name}`]));
  }
  box.append(list);
}

function renderDay(box, you) {
  const s = state;
  const speech = s.public.speech;
  if (speech.speakingId === you.playerId) {
    box.append(el('h3', { text: 'نوبت صحبت شماست' }));
    box.append(el('p', { class: 'small muted', text: 'میکروفون شما باز است. بقیه ساکت‌اند.' }));
    box.append(actionButton('پایان صحبت', 'btn-primary btn-block', () => net.send({ t: 'game.action', kind: 'speech.end' })));
    if (speech.challenges && speech.challenges.length) {
      box.append(el('div', { class: 'divider' }));
      box.append(el('h4', { text: 'درخواست‌های چالش' }));
      for (const id of speech.challenges) {
        const p = playerById(id);
        if (!p) continue;
        box.append(actionButton(`${p.name} — بده`, 'btn-block', () => net.send({ t: 'game.action', kind: 'challenge.accept', value: { targetId: id } })));
      }
    }
    return;
  }
  if (speech.challengerId === you.playerId) {
    box.append(el('h3', { text: 'چالش — صحبت کنید' }));
    box.append(el('p', { class: 'small muted', text: 'چند ثانیه میکروفون دارید.' }));
    return;
  }
  const requested = (speech.challenges || []).includes(you.playerId);
  box.append(el('p', { class: 'small muted', text: `در حال شنیدن ${playerById(speech.speakingId)?.name || ''}` }));
  box.append(
    actionButton(requested ? 'درخواست چالش ثبت شد' : 'درخواست چالش', requested ? 'btn-block' : 'btn-block btn-primary', () => {
      net.send({ t: 'game.action', kind: 'challenge.request' });
      toast('درخواست چالش ارسال شد.', 'ok', 1600);
    }, requested),
  );
}

function renderVote(box, you, final) {
  const s = state;
  box.append(el('h3', { text: final ? 'رأی نهایی' : 'رأی‌گیری' }));
  const ids = final ? s.public.candidates : s.players.filter((p) => p.alive).map((p) => p.id);
  const list = el('div', { class: 'chip-list' });
  for (const id of ids) {
    if (id === you.playerId && !final) continue;
    const p = playerById(id);
    if (!p) continue;
    const count = s.public.voteCounts?.[id];
    list.append(
      el('button', { class: 'chip', onclick: () => {
        net.send({ t: 'game.action', kind: final ? 'final.vote' : 'vote', value: { targetId: id } });
        toast('رأی ثبت شد.', 'ok', 1500);
      } }, [`${p.seat}. ${p.name}${count ? ` (${count})` : ''}`]),
    );
  }
  box.append(list);
  box.append(el('div', { class: 'row', style: 'margin-top: 10px' }, [
    actionButton('ممتنع', 'btn-sm', () => {
      net.send({ t: 'game.action', kind: final ? 'final.vote' : 'vote', value: { targetId: null } });
      toast('ممتنع ثبت شد.', 'ok', 1500);
    }),
  ]));
  if (s.public.threshold) {
    box.append(el('p', { class: 'tiny muted', text: `آستانه‌ی دفاعیه: ${s.public.threshold} رأی` }));
  }
}

function renderCandidates(box) {
  const list = el('div', { class: 'chip-list' });
  for (const id of state.public.candidates) {
    const p = playerById(id);
    if (p) list.append(el('span', { class: 'chip', text: `${p.seat}. ${p.name}` }));
  }
  box.append(list);
}

function renderPrivate(box, pr) {
  if (!pr) return;
  const boxEl = el('div', { class: 'card', style: 'margin-top: 10px' });
  if (pr.kind === 'detective') {
    const p = playerById(pr.targetId);
    boxEl.append(el('h4', { text: 'نتیجه‌ی استعلام' }));
    boxEl.append(el('p', { class: pr.isMafia ? 'badge badge-red' : 'badge badge-green', text: pr.isMafia ? 'مافیا' : 'شهروند' }));
    if (p) boxEl.append(el('div', { class: 'small muted', text: p.name }));
  } else if (pr.kind === 'reporter') {
    const p = playerById(pr.targetId);
    boxEl.append(el('h4', { text: 'نتیجه‌ی خبرنگار' }));
    boxEl.append(el('p', { class: pr.negotiated ? 'badge badge-red' : 'badge badge-green', text: pr.negotiated ? 'مذاکره شده' : 'مذاکره نشده' }));
    if (p) boxEl.append(el('div', { class: 'small muted', text: p.name }));
  } else if (pr.kind === 'doctor') {
    boxEl.append(el('h4', { text: 'نتیجه‌ی درمان' }));
    boxEl.append(el('p', { class: 'small muted', text: pr.saved ? 'درمان شما مؤثر بود.' : 'درمان شما امشب به کار نیامد.' }));
  }
  box.append(boxEl);
}

function renderInfo(you) {
  const box = $('#infoCard');
  box.innerHTML = '';
  const s = state;
  const parts = [];

  if (s.narratorOnline === false) {
    parts.push(el('div', { class: 'badge badge-red', text: 'راوی متصل نیست — بازی متوقف است' }));
  }
  if (s.public.inspection && s.public.inspection.enabled && s.public.inspection.quotaLeft > 0) {
    const ins = s.public.inspection;
    const wrap = el('div', { class: 'stack' });
    wrap.append(el('div', { class: 'row row-between' }, [
      el('h4', { style: 'margin:0', text: 'استعلام صبح' }),
      el('span', { class: 'badge', text: `سهمیه: ${ins.quotaLeft} از ${ins.quotaTotal}` }),
    ]));
    if (ins.windowOpen) {
      wrap.append(el('p', { class: 'small muted', text: `درخواست‌ها: ${ins.requestCount}${ins.reached ? ' — به حد نصاب رسید' : ''}` }));
      wrap.append(
        actionButton(ins.iRequested ? 'لغو درخواست' : 'درخواست استعلام', ins.iRequested ? 'btn-sm' : 'btn-sm btn-primary', () => {
          net.send({ t: 'game.action', kind: ins.iRequested ? 'inspection.cancel' : 'inspection.request' });
        }),
      );
    } else if (ins.lastResult) {
      wrap.append(el('p', { class: 'small', text: `نتیجه‌ی آخرین استعلام: ${ins.lastResult.mafia} مافیا، ${ins.lastResult.citizen} شهروند` }));
    }
    parts.push(wrap);
  }
  if (you.privateResult && s.phase !== 'night') {
    const pr = you.privateResult;
    const line =
      pr.kind === 'detective'
        ? `استعلام ${playerById(pr.targetId)?.name || ''}: ${pr.isMafia ? 'مافیا' : 'شهروند'}`
        : pr.kind === 'reporter'
          ? `خبرنگار ${playerById(pr.targetId)?.name || ''}: ${pr.negotiated ? 'مذاکره شده' : 'مذاکره نشده'}`
          : pr.kind === 'doctor'
            ? pr.saved
              ? 'درمان شما مؤثر بود.'
              : 'درمان شما به کار نیامد.'
            : '';
    if (line) parts.push(el('div', { class: 'badge badge-blue', text: line }));
  }
  if (s.public.threshold) {
    parts.push(el('span', { class: 'badge', text: `آستانه‌ی دفاعیه: ${s.public.threshold}` }));
  }
  if (!parts.length) parts.push(el('span', { class: 'tiny muted', text: 'اطلاعات بیشتری نیست.' }));
  for (const p of parts) box.append(p);
}

function updateTimer() {
  if (!state || !state.timer) {
    $('#timer').textContent = '—';
    $('#timer').classList.remove('warn');
    return;
  }
  const elapsed = (performance.now() - stateAt) / 1000;
  const remain = Math.max(0, state.timer.remainingMs / 1000 - elapsed);
  $('#timer').textContent = fmtClock(remain);
  $('#timer').classList.toggle('warn', remain <= 5);
}

setInterval(updateTimer, 250);

setInterval(() => {
  if (state) renderPlayers();
}, 1000);

document.addEventListener('visibilitychange', () => {
  if (!state) return;
  if (document.visibilityState === 'hidden') audio.setCanSend(false);
  else audio.setCanSend(!!state.you?.canSpeak && !muted);
});

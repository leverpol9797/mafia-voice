import { $, el, toast, qs, applyTheme, fmtClock, phaseLabel, copy } from './ui.js';
import { Net } from './net.js';
import { AudioEngine } from './audio.js';

applyTheme();

const ROLE_META = {
  boss: { name: 'رئیس مافیا', team: 'mafia' },
  negotiator: { name: 'مذاکره‌کننده', team: 'mafia' },
  mafia: { name: 'مافیای ساده', team: 'mafia' },
  doctor: { name: 'دکتر', team: 'citizen' },
  detective: { name: 'کارآگاه', team: 'citizen' },
  armored: { name: 'زره‌پوش', team: 'citizen' },
  sniper: { name: 'تک‌تیرانداز', team: 'citizen' },
  reporter: { name: 'خبرنگار', team: 'citizen' },
  citizen: { name: 'شهروند ساده', team: 'citizen' },
};

const PRESETS = {
  4: ['boss', 'doctor', 'detective', 'citizen'],
  5: ['boss', 'negotiator', 'doctor', 'detective', 'citizen'],
  6: ['boss', 'negotiator', 'doctor', 'detective', 'armored', 'citizen'],
  7: ['boss', 'negotiator', 'doctor', 'detective', 'armored', 'reporter', 'citizen'],
  8: ['boss', 'negotiator', 'doctor', 'detective', 'armored', 'sniper', 'reporter', 'citizen'],
  9: ['boss', 'negotiator', 'mafia', 'doctor', 'detective', 'armored', 'sniper', 'reporter', 'citizen'],
  10: ['boss', 'negotiator', 'mafia', 'doctor', 'detective', 'armored', 'sniper', 'reporter', 'citizen', 'citizen'],
};

let code = (qs('code') || qs('room') || '').toUpperCase();
let token = qs('token') || '';
let state = null;
let stateAt = 0;
let net = null;
let joined = false;
let audioReady = false;
let selectedPrivate = new Set();

const audio = new AudioEngine({
  onSend: (buf) => net?.sendBinary(buf),
  onCodec: (c) => net?.send({ t: 'audio.ready', codec: c }),
  onError: (m) => toast(m, 'err', 5000),
  onLevel: () => {},
});

if (code && token) {
  start();
} else {
  const last = localStorage.getItem('mafia.narrator.last');
  if (last) {
    try {
      const d = JSON.parse(last);
      $('#inCode').value = d.code || '';
      $('#inToken').value = d.token || '';
    } catch {
      /* ignore */
    }
  }
}

$('#createBtn').addEventListener('click', () => {
  const n = new Net({
    onMessage: (msg) => {
      if (msg.t === 'room.created') {
        localStorage.setItem(`mafia.narrator.${msg.code}`, msg.token);
        localStorage.setItem('mafia.narrator.last', JSON.stringify({ code: msg.code, token: msg.token }));
        location.href = msg.narratorUrl;
      } else if (msg.t === 'error') {
        toast(msg.message, 'err');
      }
    },
  });
  n.connect();
  n.auth({ t: 'narrator.create', key: $('#nKey').value.trim() });
});

$('#joinBtn').addEventListener('click', () => {
  const c = $('#inCode').value.trim().toUpperCase();
  const t = $('#inToken').value.trim();
  if (!c || !t) return toast('کد و توکن را وارد کنید.', 'err');
  location.href = `/narrator?code=${encodeURIComponent(c)}&token=${encodeURIComponent(t)}`;
});

function start() {
  $('#setup').classList.add('hidden');
  $('#panel').classList.remove('hidden');
  $('#codeBadge').textContent = code;
  net = new Net({
    onMessage: (msg) => {
      if (msg.t === 'hello') {
        joined = true;
        toast('به اتاق وصل شدی.', 'ok');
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
        return;
      }
      if (msg.t === 'notice') {
        toast(msg.text, msg.kind === 'warn' ? 'err' : 'ok');
      }
    },
    onBinary: (buf) => audio.play(buf),
    onStatus: (s) => {
      $('#connDot').className = `dot ${s === 'connected' ? 'dot-green' : 'dot-red'}`;
      $('#connText').textContent = s === 'connected' ? 'متصل' : 'قطع';
    },
    onRtt: (rtt) => {
      $('#connText').textContent = `${rtt}ms`;
    },
  });
  net.auth({ t: 'narrator.join', code, token });
}

$('#audioBtn').addEventListener('click', async () => {
  try {
    await audio.enable();
    await audio.startMic();
    audioReady = true;
    $('#audioBtn').textContent = '🎙️ صدا فعال';
    $('#audioBtn').classList.add('btn-primary');
    net?.send({ t: 'audio.ready', codec: audio.codec });
  } catch {
    toast('میکروفون فعال نشد؛ بررسی دسترسی مرورگر.', 'err', 5000);
  }
});

$('#copyLinkBtn').addEventListener('click', () => copy(`${location.origin}/?room=${code}`));
$('#lockBtn').addEventListener('click', () => cmd('lock', { on: !state?.locked }));
$('#undoBtn').addEventListener('click', () => cmd('undo'));

function cmd(name, value) {
  net.send({ t: 'narrator.cmd', cmd: name, value });
}

function btn(label, cls, onClick, disabled = false) {
  return el('button', { class: cls, onclick: onClick, disabled }, [label]);
}

function pname(id) {
  return state?.players.find((p) => p.id === id)?.name || '—';
}

function render() {
  if (!state) return;
  const s = state;
  $('#phaseBadge').textContent = phaseLabel(s.phase, s.nightStep);
  $('#phaseName').textContent = phaseLabel(s.phase, s.nightStep);
  $('#phaseTitle').textContent = titleFor(s);
  $('#lockBtn').textContent = s.locked ? 'باز کردن اتاق' : 'قفل اتاق';
  document.body.classList.toggle('night', s.phase === 'night');
  document.body.classList.toggle('day', s.phase !== 'night');
  audio.setCanSend(!!audioReady && !s.paused);

  renderGod();
  renderMain();
  renderContext();
  renderInspection();
  renderLog();
  renderQr();
  updateTimer();
}

function titleFor(s) {
  if (s.phase === 'lobby') return 'لابی — در انتظار بازیکنان';
  if (s.phase === 'night') return `شب ${s.night}`;
  if (s.phase === 'morning') return `صبح روز ${s.day}`;
  if (s.phase === 'day') return `روز ${s.day}`;
  if (s.phase === 'voting') return 'رأی‌گیری';
  if (s.phase === 'defense') return 'دفاعیه';
  if (s.phase === 'final_vote') return 'رأی نهایی';
  if (s.phase === 'last_words') return 'حرف آخر';
  return 'پایان بازی';
}

function renderGod() {
  const body = $('#godBody');
  body.innerHTML = '';
  const g = state.god;
  if (!g) {
    const roles = state.roleNames || [];
    state.players.forEach((p, i) => {
      const r = roles[i];
      const tr = el('tr', {}, [
        el('td', { text: String(p.seat) }),
        el('td', { text: p.name }),
        el('td', {}, [el('span', { class: `role-chip ${r?.team || 'citizen'}`, text: r?.name || '—' })]),
        el('td', { class: 'tiny', text: p.connected ? 'متصل' : 'قطع' }),
        el('td', {}, []),
      ]);
      body.append(tr);
    });
    $('#counts').textContent = `${state.players.length} بازیکن`;
    return;
  }
  for (const p of g.roles) {
    const member = state.players.find((x) => x.id === p.id);
    const muted = member?.muted;
    const tr = el('tr', { class: p.alive ? '' : 'dead' }, [
      el('td', { text: String(p.seat) }),
      el('td', { text: p.name }),
      el('td', {}, [el('span', { class: `role-chip ${p.team}`, text: p.roleName })]),
      el('td', { class: 'tiny', text: p.alive ? (member?.connected ? 'زنده' : 'قطع') : 'خارج' }),
      el('td', {}, [
        el('button', {
          class: 'btn-sm btn-ghost',
          title: 'میوت',
          onclick: () => cmd('mute', { playerId: p.id, on: !muted }),
        }, [muted ? '🔇' : '🎙️']),
        el('button', {
          class: `btn-sm btn-ghost`,
          title: 'کانال خصوصی',
          onclick: () => {
            if (selectedPrivate.has(p.id)) selectedPrivate.delete(p.id);
            else selectedPrivate.add(p.id);
            sendPrivate();
          },
        }, [selectedPrivate.has(p.id) ? '🔒' : '👂']),
      ]),
    ]);
    body.append(tr);
  }
  $('#counts').textContent = `${g.mafiaAlive} مافیا / ${g.citizensAlive} شهر`;
}

function sendPrivate() {
  cmd('private', { on: selectedPrivate.size > 0, targets: [...selectedPrivate] });
}

function renderMain() {
  const box = $('#mainControls');
  box.innerHTML = '';
  const s = state;
  const g = s.god;

  if (s.winner && s.phase !== 'ended') {
    box.append(el('div', { class: 'badge badge-gold', text: s.winner === 'mafia' ? 'شرط برد مافیا محقق شد' : 'شرط برد شهروندان محقق شد' }));
    box.append(btn('پایان بازی و اعلام نقش‌ها', 'btn-primary btn-block', () => cmd('end')));
    return;
  }

  if (s.phase === 'lobby') {
    const blockReason = startBlockReason(s);
    box.append(btn('شروع بازی', 'btn-primary', () => cmd('start'), !!blockReason));
    if (blockReason) box.append(el('div', { class: 'badge badge-red', style: 'margin:6px 0', text: blockReason }));
    box.append(btn('ویرایش نقش‌ها', '', openRoles));
    box.append(btn('تنظیمات', '', openSettings));
    box.append(btn('میوت همه', '', () => cmd('mute', { on: true })));
    box.append(btn('آن‌میوت همه', '', () => cmd('mute', { on: false })));
    return;
  }

  if (s.phase === 'night') {
    box.append(btn('حل‌وفصل شب', 'btn-primary', () => cmd('night.resolve')));
    box.append(btn('اعلام صبح', '', () => cmd('morning.begin')));
    box.append(btn('بیدار کردن ساختگی', '', () => cmd('timer.set', { seconds: s.settings.fakeWakeSeconds })));
    box.append(btn('میوت همه', '', () => cmd('mute', { on: true })));
    box.append(btn(s.paused ? 'ادامه' : 'توقف', '', () => cmd(s.paused ? 'resume' : 'pause')));
    return;
  }

  if (s.phase === 'morning') {
    box.append(btn('شروع روز', 'btn-primary', () => cmd('day.begin')));
    box.append(btn('باز کردن پنجره استعلام', '', () => cmd('inspection.open')));
    box.append(btn('شروع شب بعد', '', () => cmd('night.begin')));
    return;
  }

  if (s.phase === 'day') {
    box.append(btn('نفر بعد', 'btn-primary', () => cmd('day.next')));
    box.append(btn('شروع رأی‌گیری', 'btn-primary', () => cmd('vote.begin')));
    box.append(btn('پایان نوبت فعلی', '', () => cmd('challenge.end')));
    return;
  }

  if (s.phase === 'voting') {
    box.append(btn('پایان رأی‌گیری', 'btn-primary', () => cmd('vote.close')));
    return;
  }

  if (s.phase === 'defense') {
    box.append(btn('دفاعیه‌ی بعدی', 'btn-primary', () => cmd('defense.next')));
    box.append(btn('پایان دفاعیه‌ها', '', () => cmd('defense.next')));
    return;
  }

  if (s.phase === 'final_vote') {
    box.append(el('span', { class: 'badge badge-gold', text: 'منتظر تصمیم راوی' }));
    return;
  }

  if (s.phase === 'last_words') {
    box.append(btn('پایان حرف آخر → شب', 'btn-primary', () => cmd('lastwords.end')));
    return;
  }

  if (s.phase === 'ended') {
    box.append(btn('نمایش نقش‌ها', '', () => cmd('reveal', { on: true })));
  }

  box.append(btn('تنظیمات', '', openSettings));
  box.append(btn('پایان بازی', 'btn-danger', () => {
    if (confirm('بازی تمام شود؟')) cmd('end');
  }));
}

// بازیکن‌های انتخاب‌شده برای شروع بازی (state از سرور)
function selectedPlayerIds() {
  const players = state?.players ?? [];
  const sel = state?.selectedPlayerIds;
  if (sel === null || sel === undefined) return players.map((p) => p.id);
  const set = new Set(sel);
  return players.filter((p) => set.has(p.id)).map((p) => p.id);
}
function selectedCount() { return selectedPlayerIds().length; }

// دلیل غیرفعال بودن «شروع بازی» (اگر غیرفعال باشد)
function startBlockReason(s) {
  const n = selectedCount();
  if (n < 4) return `حداقل ۴ بازیکن انتخاب‌شده لازم است (الان ${n} نفر انتخاب شده).`;
  if (!s.canStart) {
    const errs = s.validation?.errors ?? [];
    if (errs.length) return errs.join(' ');
    return 'تعداد نقش‌های انتخاب‌شده با تعداد بازیکن‌های انتخاب‌شده برابر نیست؛ «ویرایش نقش‌ها» را باز کنید.';
  }
  return null;
}
function setSelection(ids) { cmd('players.select', { playerIds: ids }); }

function renderContext() {
  const box = $('#contextPanel');
  box.innerHTML = '';
  const s = state;
  const g = s.god;

  if (s.phase === 'lobby') {
    box.append(el('h3', { text: 'انتخاب بازیکن‌ها' }));
    const selected = selectedPlayerIds();
    const list = el('div', { class: 'stack', style: 'gap:6px' });
    for (const p of s.players) {
      const cb = el('input', { type: 'checkbox' });
      cb.checked = selected.includes(p.id);
      cb.addEventListener('change', () => {
        const cur = selectedPlayerIds();
        const next = cb.checked ? [...cur, p.id] : cur.filter((x) => x !== p.id);
        setSelection(next);
      });
      list.append(el('label', { class: 'row', style: 'gap:8px;cursor:pointer;margin:0' }, [
        cb,
        el('span', { text: `${p.seat}. ${p.name} ${p.connected ? '' : '(قطع)'}` }),
      ]));
    }
    if (!s.players.length) list.append(el('span', { class: 'chip', text: 'هنوز کسی وارد نشده' }));
    box.append(list);
    const selRow = el('div', { class: 'row' });
    selRow.append(btn('انتخاب همه', 'btn-sm', () => setSelection(s.players.map((p) => p.id))));
    selRow.append(btn('هیچ‌کس', 'btn-sm', () => setSelection([])));
    selRow.append(el('span', { class: 'badge', text: `انتخاب‌شده: ${selectedCount()} / ${s.players.length}` }));
    box.append(selRow);
    if (s.validation) {
      for (const w of s.validation.warnings) box.append(el('div', { class: 'badge badge-gold', text: w }));
      for (const e of s.validation.errors) box.append(el('div', { class: 'badge badge-red', text: e }));
    }
    box.append(el('p', { class: 'small muted', text: `نقش‌ها: ${(s.roleNames || []).map((r) => r.name).join('، ')}` }));
    return;
  }

  if (!g) return;

  if (s.phase === 'night') {
    box.append(el('h3', { text: 'گام شب' }));
    const steps = [
      ['intro', 'شهر خواب'],
      ['mafia', 'مافیا'],
      ['doctor', 'دکتر'],
      ['detective', 'کارآگاه'],
      ['sniper', 'تک‌تیرانداز'],
      ['reporter', 'خبرنگار'],
    ];
    const chips = el('div', { class: 'chip-list' });
    for (const [id, label] of steps) {
      chips.append(el('button', {
        class: `chip ${s.nightStep === id ? 'on' : ''}`,
        onclick: () => cmd('night.step', { step: id }),
      }, [label]));
    }
    box.append(chips);

    box.append(el('div', { class: 'divider' }));
    box.append(el('h4', { text: 'اکشن‌ها' }));
    box.append(nightActionForm());
    box.append(el('div', { class: 'divider' }));
    box.append(el('h4', { text: 'ترتیب بیدار شدن' }));
    const wake = el('div', { class: 'chip-list' });
    for (const w of g.wakeList) {
      wake.append(el('button', {
        class: `chip ${!w.alive ? 'off' : ''}`,
        onclick: () => cmd('night.step', { step: w.role === 'boss' || w.role === 'negotiator' || w.role === 'mafia' ? 'mafia' : w.role }),
      }, [`${ROLE_META[w.role]?.name || w.role}${w.alive ? '' : ' (خالی)'}`]));
    }
    box.append(wake);

    if (g.lastNightResult) {
      box.append(el('div', { class: 'divider' }));
      box.append(nightResultView(g.lastNightResult));
    }
    return;
  }

  if (s.phase === 'morning' || s.phase === 'day') {
    const nr = g.lastNightResult;
    if (nr) {
      box.append(el('h3', { text: 'متن پیشنهادی اعلام صبح' }));
      const text = announcementText(nr);
      const ta = el('textarea', { rows: 3, id: 'announceText' });
      ta.value = text;
      box.append(ta);
      box.append(el('div', { class: 'row' }, [btn('کپی متن', 'btn-sm', () => copy(ta.value))]));
      box.append(nightResultView(nr));
    }
    if (s.phase === 'day') {
      box.append(el('div', { class: 'divider' }));
      box.append(el('h3', { text: 'نوبت‌های صحبت' }));
      const queue = s.public.speech.queue || [];
      const list = el('div', { class: 'chip-list' });
      queue.forEach((id, i) => {
        const active = id === s.public.speech.speakingId;
        list.append(el('span', { class: `chip ${active ? 'on' : ''}`, text: `${i + 1}. ${pname(id)}` }));
      });
      box.append(list);
      if (s.public.speech.challenges?.length) {
        box.append(el('h4', { text: 'درخواست‌های چالش' }));
        for (const id of s.public.speech.challenges) {
          box.append(btn(`پذیرش چالش ${pname(id)}`, 'btn-sm', () => cmd('challenge.accept', { targetId: id })));
        }
      }
    }
    return;
  }

  if (s.phase === 'voting' || s.phase === 'final_vote') {
    box.append(el('h3', { text: s.phase === 'voting' ? 'آرای روز' : 'آرای نهایی' }));
    const votes = s.phase === 'voting' ? g.votes : g.finalVotes;
    const tally = {};
    for (const [voter, target] of Object.entries(votes)) {
      const key = target === 'abstain' ? 'abstain' : target;
      tally[key] = (tally[key] || 0) + 1;
      box.append(el('div', { class: 'tiny muted', text: `${pname(voter)} → ${target === 'abstain' ? 'ممتنع' : pname(target)}` }));
    }
    box.append(el('div', { class: 'divider' }));
    for (const [id, n] of Object.entries(tally)) {
      box.append(el('div', { class: 'row row-between' }, [
        el('span', { text: id === 'abstain' ? 'ممتنع' : pname(id) }),
        el('span', { class: 'badge', text: String(n) }),
      ]));
    }
    box.append(el('p', { class: 'tiny muted', text: `آستانه: ${g.threshold} رأی` }));
    if (s.phase === 'final_vote') {
      box.append(el('h4', { text: 'تصمیم نهایی' }));
      for (const id of g.candidates) {
        box.append(btn(`اخراج ${pname(id)}`, 'btn-danger btn-block', () => cmd('final.decide', { targetId: id })));
      }
      box.append(btn('هیچ‌کس اخراج نشود', 'btn-block', () => cmd('final.decide', { targetId: null })));
    }
    return;
  }

  if (s.phase === 'defense') {
    box.append(el('h3', { text: 'کاندیداهای دفاعیه' }));
    const list = el('div', { class: 'chip-list' });
    g.candidates.forEach((id, i) => {
      list.append(el('span', { class: `chip ${i === g.defenseIndex ? 'on' : ''}`, text: `${i + 1}. ${pname(id)}` }));
    });
    box.append(list);
    box.append(el('p', { class: 'small muted', text: `در حال دفاع: ${pname(g.defenseQueue[g.defenseIndex])}` }));
    return;
  }

  if (s.phase === 'last_words') {
    box.append(el('h3', { text: 'حرف آخر' }));
    box.append(el('p', { text: `در حال صحبت: ${pname(s.public.speech.spotlightId)}` }));
    return;
  }

  if (s.phase === 'ended') {
    box.append(el('h3', { text: s.winner === 'mafia' ? 'برد مافیا' : 'برد شهروندان' }));
    for (const p of g.roles) {
      box.append(el('div', { class: 'row row-between' }, [
        el('span', { text: `${p.seat}. ${p.name}` }),
        el('span', { class: `role-chip ${p.team}`, text: p.roleName }),
      ]));
    }
  }
}

function nightActionForm() {
  const g = state.god;
  const wrap = el('div', { class: 'stack' });
  const alive = g.roles.filter((p) => p.alive);
  const pick = (kind, label, extra = {}) => {
    const row = el('div', {});
    row.append(el('div', { class: 'small muted', text: label }));
    const chips = el('div', { class: 'chip-list' });
    for (const p of alive) {
      chips.append(el('button', { class: 'chip', onclick: () => cmd('night.action', { kind, targetId: p.id, ...extra }) }, [`${p.seat}. ${p.name}`]));
    }
    chips.append(el('button', { class: 'chip', onclick: () => cmd('night.action', { kind, targetId: null, ...extra }) }, ['— هیچ‌کس —']));
    row.append(chips);
    return row;
  };
  if (state.nightStep === 'mafia') {
    wrap.append(pick('mafia', 'هدف تیر مافیا'));
    wrap.append(pick('negotiate', 'هدف مذاکره (این شب تیر لغو می‌شود)'));
  } else if (state.nightStep === 'doctor') {
    const row = el('div', {});
    row.append(el('div', { class: 'small muted', text: 'درمان (چند انتخابی)' }));
    const selected = new Set();
    const chips = el('div', { class: 'chip-list' });
    for (const p of alive) {
      const c = el('button', { class: 'chip', onclick: () => {
        if (selected.has(p.id)) selected.delete(p.id);
        else selected.add(p.id);
        c.classList.toggle('on', selected.has(p.id));
      } }, [`${p.seat}. ${p.name}`]);
      chips.append(c);
    }
    row.append(chips);
    row.append(btn('ثبت درمان', 'btn-sm btn-primary', () => cmd('night.action', { kind: 'doctor', targets: [...selected] })));
    wrap.append(row);
  } else if (state.nightStep === 'detective') {
    wrap.append(pick('detective', 'استعلام کارآگاه'));
  } else if (state.nightStep === 'sniper') {
    wrap.append(pick('sniper', 'شلیک تک‌تیرانداز'));
  } else if (state.nightStep === 'reporter') {
    wrap.append(pick('reporter', 'استعلام خبرنگار'));
  } else {
    wrap.append(el('p', { class: 'small muted', text: 'گام فعلی: مقدمه‌ی شب. با دکمه‌های بالا نقش‌ها را بیدار کنید.' }));
  }
  return wrap;
}

function nightResultView(nr) {
  const box = el('div', { class: 'stack' });
  box.append(el('h4', { text: 'نتیجه‌ی شب' }));
  if (nr.silent) box.append(el('div', { class: 'badge badge-gold', text: 'بدون اعلام (تیر به رئیس)' }));
  const names = nr.deaths.map((id) => pname(id));
  box.append(el('div', { class: 'small', text: names.length ? `خارج‌شده‌ها: ${names.join('، ')}` : 'کسی خارج نشد.' }));
  if (nr.negotiation) {
    box.append(el('div', { class: 'small muted', text: `مذاکره: ${nr.negotiation.success ? 'موفق' : 'ناموفق'} — ${pname(nr.negotiation.targetId)}` }));
  }
  if (nr.sniper) {
    const map = { mafia_killed: 'مافیا زده شد', sniper_died: 'تک‌تیرانداز خارج شد', nothing: 'تیر به رئیس بی‌اثر بود', no_bullet: 'تیر نداشت', not_sniper: 'تک‌تیرانداز زنده نبود' };
    box.append(el('div', { class: 'small muted', text: `تک‌تیرانداز: ${map[nr.sniper.outcome] || nr.sniper.outcome}` }));
  }
  if (nr.mafiaKill) {
    const map = { armor: 'زره مانع شد', heal: 'درمان مانع شد' };
    box.append(el('div', { class: 'small muted', text: `تیر مافیا: ${nr.mafiaKill.canceled ? 'لغو شد' : nr.mafiaKill.blocked ? map[nr.mafiaKill.blocked] : nr.mafiaKill.killed ? 'هدف خارج شد' : 'بدون تیر'} — ${pname(nr.mafiaKill.targetId)}` }));
  }
  if (nr.detectiveResult) {
    box.append(el('div', { class: 'small muted', text: `کارآگاه: ${pname(nr.detectiveResult.targetId)} = ${nr.detectiveResult.isMafia ? 'مافیا' : 'شهروند'}` }));
  }
  if (nr.reporterResult) {
    box.append(el('div', { class: 'small muted', text: `خبرنگار: ${pname(nr.reporterResult.targetId)} = ${nr.reporterResult.negotiated ? 'مذاکره‌شده' : 'مذاکره‌نشده'}` }));
  }
  return box;
}

function announcementText(nr) {
  if (nr.silent) return 'امشب هیچ اعلامی لازم نیست.';
  const names = nr.deaths.map((id) => pname(id)).filter(Boolean);
  let out = names.length
    ? `امشب ${names.join('، ')} از بازی خارج شد${names.length > 1 ? 'ند' : ''}.`
    : 'امشب کسی از بازی خارج نشد.';
  if (nr.sniper?.outcome === 'mafia_killed') out += ' تبریک به این شهر که چنین تک‌تیرانداری دارد.';
  return out;
}

function renderInspection() {
  const box = $('#inspectionPanel');
  box.innerHTML = '';
  const g = state.god;
  if (!g) {
    box.classList.add('hidden');
    return;
  }
  box.classList.remove('hidden');
  const ins = g.inspection;
  box.append(el('h3', { text: 'استعلام صبح' }));
  box.append(el('div', { class: 'row row-between' }, [
    el('span', { class: 'small muted', text: 'سهمیه' }),
    el('span', { class: 'badge', text: `${state.settings.inspectionQuota - ins.quotaUsed} از ${state.settings.inspectionQuota}` }),
  ]));
  if (ins.windowOpen) {
    box.append(el('div', { class: 'badge badge-green', text: 'پنجره باز است' }));
    box.append(el('div', { class: 'small', text: `درخواست‌ها: ${ins.requests.length}` }));
    const list = el('div', { class: 'chip-list' });
    for (const id of ins.requests) list.append(el('span', { class: 'chip', text: pname(id) }));
    box.append(list);
    box.append(el('div', { class: 'row' }, [
      btn('تأیید و اعلام', 'btn-primary btn-sm', () => cmd('inspection.approve')),
      btn('رد', 'btn-sm', () => cmd('inspection.reject')),
    ]));
  } else if (ins.lastResult) {
    box.append(el('div', { class: 'small', text: `آخرین نتیجه: ${ins.lastResult.mafia} مافیا، ${ins.lastResult.citizen} شهروند` }));
  } else {
    box.append(el('div', { class: 'tiny muted', text: 'پنجره‌ای باز نیست.' }));
  }
  box.append(el('div', { class: 'divider' }));
  box.append(el('div', { class: 'row row-between' }, [
    el('span', { class: 'small muted', text: 'مذاکره' }),
    el('span', { class: 'badge', text: g.negotiationUsedNight ? `شب ${g.negotiationUsedNight}` : 'استفاده نشده' }),
  ]));
  box.append(el('div', { class: 'row row-between' }, [
    el('span', { class: 'small muted', text: 'خبرنگار' }),
    el('span', { class: 'badge', text: g.reporterWakes ? 'بیدار' : 'خواب' }),
  ]));
}

function renderLog() {
  const box = $('#log');
  box.innerHTML = '';
  const events = state.god?.events || [];
  const labels = {
    'game.created': 'ساخت بازی',
    'night.begin': 'شروع شب',
    'night.mafia_target': 'هدف مافیا',
    'night.negotiation_target': 'هدف مذاکره',
    'night.negotiation_success': 'مذاکره موفق',
    'night.negotiation_failed': 'مذاکره ناموفق',
    'night.doctor': 'درمان',
    'night.detective': 'استعلام کارآگاه',
    'night.sniper': 'شلیک تک‌تیرانداز',
    'night.sniper_boss': 'تیر به رئیس',
    'night.reporter': 'استعلام خبرنگار',
    'night.kill_blocked_armor': 'زره مانع تیر',
    'night.kill_blocked_heal': 'درمان مانع تیر',
    'night.resolved': 'حل‌وفصل شب',
    'morning.begin': 'شروع صبح',
    'day.begin': 'شروع روز',
    'day.speaker': 'نوبت صحبت',
    'challenge.request': 'درخواست چالش',
    'challenge.accepted': 'چالش پذیرفته شد',
    'vote.begin': 'شروع رأی‌گیری',
    'vote.candidates': 'کاندیداهای دفاعیه',
    'vote.no_defense': 'بدون دفاعیه',
    'vote.armored_survived': 'زره‌پوش نجات یافت',
    'vote.ejected': 'اخراج',
    'vote.no_ejection': 'بدون اخراج',
    'defense.done': 'پایان دفاعیه‌ها',
    'player.died': 'خروج بازیکن',
    'inspection.window_open': 'باز شدن استعلام',
    'inspection.request': 'درخواست استعلام',
    'inspection.approved': 'تأیید استعلام',
    'inspection.rejected': 'رد استعلام',
    'game.winner': 'برنده',
    'game.ended': 'پایان بازی',
  };
  for (const e of events.slice().reverse()) {
    const label = labels[e.type] || e.type;
    const data = e.data ? Object.entries(e.data).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' · ') : '';
    box.append(el('div', { class: `log-item ${e.type.includes('died') || e.type.includes('ejected') ? 'danger' : ''}` }, [
      el('div', { text: label }),
      data ? el('div', { class: 'tiny muted', text: data }) : null,
    ]));
  }
}

function renderQr() {
  if ($('#qrBox').dataset.done === '1') return;
  const url = `${location.origin}/?room=${code}`;
  $('#joinUrl').textContent = url;
  try {
    const qr = window.qrcode(0, 'M');
    qr.addData(url);
    qr.make();
    $('#qrBox').innerHTML = qr.createSvgTag({ cellSize: 4, margin: 2 });
    $('#qrBox').dataset.done = '1';
  } catch {
    /* ignore */
  }
}

function updateTimer() {
  if (!state?.timer) {
    $('#timer').textContent = '—';
    $('#bigTimer').textContent = '—';
    return;
  }
  const elapsed = (performance.now() - stateAt) / 1000;
  const remain = Math.max(0, state.timer.remainingMs / 1000 - elapsed);
  $('#timer').textContent = fmtClock(remain);
  $('#bigTimer').textContent = fmtClock(remain);
  $('#bigTimer').classList.toggle('warn', remain <= 5);
}

setInterval(updateTimer, 250);

// ---------- modals ----------

function modal(title, content, onSave) {
  const host = $('#modalHost');
  host.innerHTML = '';
  const back = el('div', { class: 'modal-backdrop' });
  const box = el('div', { class: 'modal' });
  box.append(el('div', { class: 'row row-between' }, [el('h3', { text: title }), el('button', { class: 'btn-sm btn-ghost', onclick: () => (host.innerHTML = '') }, ['✕'])]));
  box.append(content);
  if (onSave) {
    box.append(el('div', { class: 'row', style: 'margin-top: 14px' }, [
      el('button', { class: 'btn-primary', onclick: () => { onSave(); host.innerHTML = ''; } }, ['ذخیره']),
      el('button', { onclick: () => (host.innerHTML = '') }, ['انصراف']),
    ]));
  }
  back.append(box);
  host.append(back);
}

function openSettings() {
  const s = state.settings;
  const fields = [
    ['speechSeconds', 'زمان صحت (ثانیه)', 'number'],
    ['challengeSeconds', 'زمان چالش (ثانیه)', 'number'],
    ['defenseSeconds', 'زمان دفاعیه (ثانیه)', 'number'],
    ['lastWordsSeconds', 'زمان حرف آخر (ثانیه)', 'number'],
    ['mafiaDiscussionSeconds', 'مشورت مافیا (ثانیه)', 'number'],
    ['nightActionSeconds', 'اکشن شب (ثانیه)', 'number'],
    ['voteSeconds', 'رأی هر نفر (ثانیه)', 'number'],
    ['inspectionWindowSeconds', 'پنجره استعلام (ثانیه)', 'number'],
    ['fakeWakeSeconds', 'بیدار کردن ساختگی (ثانیه)', 'number'],
    ['challengesPerSpeech', 'سقف چالش هر نوبت', 'number'],
    ['challengesPerDay', 'سقف چالش روزانه', 'number'],
    ['inspectionQuota', 'سهمیه استعلام', 'number'],
    ['inspectionThreshold', 'حد نصاب استعلام', 'number'],
    ['audioBitrate', 'bitrate صدا (bps)', 'number'],
    ['jitterMs', 'jitter buffer (ms)', 'number'],
  ];
  const form = el('div', {});
  const inputs = {};
  for (const [key, label, type] of fields) {
    const row = el('div', { style: 'margin-bottom: 8px' });
    row.append(el('label', { text: label }));
    const inp = el('input', { type, value: String(s[key] ?? '') });
    inputs[key] = inp;
    row.append(inp);
    form.append(row);
  }
  const toggles = [
    ['challengeEnabled', 'چالش فعال'],
    ['allowAbstain', 'ممتنع مجاز'],
    ['thresholdPublic', 'آستانه علنی'],
    ['inspectionEnabled', 'استعلام صبح فعال'],
    ['inspectionShowRequesters', 'نمایش نام درخواست‌دهندگان'],
    ['inspectionAllowSingleGroup', 'گروه تک‌نفره مجاز'],
    ['announceDeathNames', 'اعلام نام خارج‌شده‌ها'],
    ['announceRoleOnDeath', 'اعلام نقش هنگام خروج'],
    ['deadChannel', 'کانال مرده‌ها'],
    ['autoMode', 'حالت خودکار'],
    ['audioLowBandwidth', 'حالت کم‌مصرف صدا'],
  ];
  for (const [key, label] of toggles) {
    const sw = el('label', { class: 'switch' }, [el('span', { text: label }), el('input', { type: 'checkbox', checked: !!s[key] })]);
    sw.querySelector('input').dataset.key = key;
    form.append(sw);
  }
  const sel = (key, label, options) => {
    const row = el('div', { style: 'margin: 8px 0' });
    row.append(el('label', { text: label }));
    const s2 = el('select', {});
    for (const [v, l] of options) s2.append(el('option', { value: v, selected: s[key] === v }, [l]));
    s2.dataset.key = key;
    row.append(s2);
    form.append(row);
  };
  sel('thresholdMode', 'حالت آستانه', [['auto', 'خودکار (مافیا + ۱)'], ['fixed', 'ثابت'], ['manual', 'دستی']]);
  sel('voteVisibility', 'نمایش رأی‌ها', [['none', 'هیچ'], ['count', 'فقط تعداد'], ['full', 'کامل']]);
  sel('seatOrder', 'ترتیب نوبت', [['asc', 'از ۱ تا آخر'], ['random', 'تصادفی'], ['startFrom', 'از شماره مشخص'], ['afterLastEliminated', 'بعد از آخرین خارج‌شده']]);
  sel('defenseOrder', 'ترتیب دفاعیه', [['seat', 'شماره'], ['votes', 'بیشترین رأی']]);

  modal('تنظیمات', form, () => {
    const out = {};
    for (const [k, inp] of Object.entries(inputs)) out[k] = Number(inp.value);
    for (const inp of form.querySelectorAll('input[type=checkbox]')) out[inp.dataset.key] = inp.checked;
    for (const s2 of form.querySelectorAll('select')) out[s2.dataset.key] = s2.value;
    net.send({ t: 'settings.update', settings: out });
    toast('تنظیمات ذخیره شد.', 'ok');
  });
}

function openRoles() {
  const count = selectedCount() || state.players.length || 6;
  const counts = {};
  const current = state.roleNames
    ? state.roleNames.map((r) => r.id)
    : PRESETS[Math.min(10, Math.max(4, count))] || PRESETS[6];
  for (const r of current) counts[r] = (counts[r] || 0) + 1;
  const form = el('div', {});
  const total = el('div', { class: 'badge', text: '' });
  const warn = el('div', { class: 'small', style: 'margin-top: 8px' });

  const renderCounts = () => {
    form.innerHTML = '';
    form.append(total);
    for (const [id, meta] of Object.entries(ROLE_META)) {
      const n = counts[id] || 0;
      const row = el('div', { class: 'row row-between', style: 'padding:6px 0;border-bottom:1px solid var(--line)' }, [
        el('span', { class: `role-chip ${meta.team}`, text: meta.name }),
        el('span', { class: 'row' }, [
          el('button', { class: 'btn-sm', onclick: () => { counts[id] = Math.max(0, (counts[id] || 0) - 1); renderCounts(); } }, ['−']),
          el('span', { style: 'min-width:24px;text-align:center', text: String(n) }),
          el('button', { class: 'btn-sm', onclick: () => { counts[id] = (counts[id] || 0) + 1; renderCounts(); } }, ['+']),
        ]),
      ]);
      form.append(row);
    }
    const sum = Object.values(counts).reduce((a, b) => a + b, 0);
    total.textContent = `مجموع نقش‌ها: ${sum} / بازیکنان: ${count}`;
    total.className = `badge ${sum === count ? 'badge-green' : 'badge-red'}`;
    warn.innerHTML = '';
    if (sum !== count) warn.append(el('div', { class: 'badge badge-red', text: 'تعداد نقش‌ها با بازیکنان برابر نیست.' }));
    if ((counts.reporter || 0) > 0 && (counts.negotiator || 0) === 0) {
      warn.append(el('div', { class: 'badge badge-gold', text: 'خبرنگار بدون مذاکره‌کننده بی‌اثر است.' }));
    }
  };
  renderCounts();

  const presetBtn = el('button', { class: 'btn-sm', onclick: () => {
    const p = PRESETS[Math.min(10, Math.max(4, count))] || PRESETS[6];
    for (const k of Object.keys(counts)) delete counts[k];
    for (const r of p) counts[r] = (counts[r] || 0) + 1;
    renderCounts();
  } }, ['پیش‌فرض این تعداد بازیکن']);

  form.prepend(presetBtn);
  form.append(warn);

  modal('ویرایش نقش‌ها', form, () => {
    const roles = [];
    for (const [id, n] of Object.entries(counts)) for (let i = 0; i < n; i++) roles.push(id);
    cmd('roles.set', { roles });
    toast('نقش‌ها ذخیره شد.', 'ok');
  });
}

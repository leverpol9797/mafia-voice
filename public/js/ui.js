export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'html') node.innerHTML = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of [].concat(children)) {
    if (c === null || c === undefined) continue;
    node.append(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return node;
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

let toastHost = null;
export function toast(text, kind = 'info', ms = 3200) {
  if (!toastHost) {
    toastHost = el('div', { class: 'toast-host' });
    document.body.append(toastHost);
  }
  const node = el('div', { class: `toast ${kind}`, text });
  toastHost.append(node);
  setTimeout(() => node.remove(), ms);
}

export function fmtClock(sec) {
  const s = Math.max(0, Math.ceil(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return m > 0 ? `${m}:${String(r).padStart(2, '0')}` : String(r);
}

export function qs(name) {
  return new URLSearchParams(location.search).get(name) || '';
}

export function applyTheme() {
  const saved = localStorage.getItem('mafia.theme') || 'dark';
  document.documentElement.dataset.theme = saved;
  return saved;
}

export function toggleTheme() {
  const cur = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  document.documentElement.dataset.theme = cur;
  localStorage.setItem('mafia.theme', cur);
  return cur;
}

export function copy(text) {
  try {
    navigator.clipboard.writeText(text);
    toast('کپی شد.', 'ok');
  } catch {
    toast('کپی ممکن نشد.', 'err');
  }
}

export function phaseLabel(phase, nightStep) {
  const map = {
    lobby: 'لابی',
    night: 'شب',
    morning: 'صبح',
    day: 'روز',
    voting: 'رأی‌گیری',
    defense: 'دفاعیه',
    final_vote: 'رأی نهایی',
    last_words: 'حرف آخر',
    ended: 'پایان',
  };
  const base = map[phase] || phase;
  if (phase === 'night' && nightStep) {
    const steps = {
      intro: 'شهر به خواب می‌رود',
      mafia: 'جلسه‌ی مافیا',
      doctor: 'دکتر',
      detective: 'کارآگاه',
      sniper: 'تک‌تیرانداز',
      reporter: 'خبرنگار',
      resolve: 'حل‌وفصل شب',
    };
    return `${base} · ${steps[nightStep] || nightStep}`;
  }
  return base;
}

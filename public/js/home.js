import { $, $$, toast, qs, applyTheme, toggleTheme } from './ui.js';
import { Net } from './net.js';

applyTheme();

const savedName = localStorage.getItem('mafia.name') || '';
$('#name').value = savedName;
$('#code').value = (qs('code') || qs('room') || '').toUpperCase();

$$('#tabs button').forEach((b) => {
  b.addEventListener('click', () => {
    $$('#tabs button').forEach((x) => x.classList.toggle('active', x === b));
    $('#playerTab').classList.toggle('hidden', b.dataset.tab !== 'player');
    $('#narratorTab').classList.toggle('hidden', b.dataset.tab !== 'narrator');
  });
});

$('#themeBtn').addEventListener('click', toggleTheme);

$('#joinBtn').addEventListener('click', () => {
  const code = $('#code').value.trim().toUpperCase();
  const name = $('#name').value.trim();
  if (code.length < 4) return toast('کد اتاق را وارد کنید.', 'err');
  if (!name) return toast('نام نمایشی را وارد کنید.', 'err');
  localStorage.setItem('mafia.name', name);
  location.href = `/play?code=${encodeURIComponent(code)}`;
});

$('#createBtn').addEventListener('click', () => {
  const net = new Net({
    onMessage: (msg) => {
      if (msg.t === 'room.created') {
        localStorage.setItem('mafia.narrator.' + msg.code, msg.token);
        localStorage.setItem('mafia.narrator.last', JSON.stringify({ code: msg.code, token: msg.token }));
        location.href = msg.narratorUrl;
      } else if (msg.t === 'error') {
        toast(msg.message, 'err');
        net.close();
      }
    },
    onStatus: (s) => {
      if (s === 'disconnected') toast('اتصال قطع شد؛ تلاش مجدد…', 'err');
    },
  });
  net.connect();
  net.auth({ t: 'narrator.create', key: $('#nKey').value.trim() });
  $('#createBtn').disabled = true;
  setTimeout(() => ($('#createBtn').disabled = false), 6000);
});

$('#nJoinBtn').addEventListener('click', () => {
  const code = $('#nCode').value.trim().toUpperCase();
  const token = $('#nToken').value.trim();
  if (!code || !token) return toast('کد و توکن را وارد کنید.', 'err');
  location.href = `/narrator?code=${encodeURIComponent(code)}&token=${encodeURIComponent(token)}`;
});

const last = localStorage.getItem('mafia.narrator.last');
if (last) {
  try {
    const { code, token } = JSON.parse(last);
    if (code && token && !qs('code')) {
      $('#nCode').value = code;
      $('#nToken').value = token;
    }
  } catch {
    /* ignore */
  }
}

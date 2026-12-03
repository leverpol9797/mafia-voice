import { $, applyTheme, toast } from './ui.js';
import { AudioEngine } from './audio.js';
import { Net } from './net.js';

applyTheme();

const rows = [];
const addRow = (label, ok, detail = '') => {
  rows.push(
    `<div class="row row-between"><span>${label}</span><span class="badge ${ok ? 'badge-green' : 'badge-red'}">${ok ? 'بله' : 'خیر'}</span></div>${detail ? `<div class="tiny muted">${detail}</div>` : ''}`,
  );
};
addRow('Secure context (HTTPS/localhost)', window.isSecureContext);
addRow('AudioWorklet', 'audioWorklet' in (window.AudioContext?.prototype || {}));
addRow('getUserMedia', !!navigator.mediaDevices?.getUserMedia);
addRow('WebCodecs AudioEncoder (Opus)', typeof AudioEncoder !== 'undefined');
addRow('WebCodecs AudioDecoder (Opus)', typeof AudioDecoder !== 'undefined');
addRow('Wake Lock', 'wakeLock' in navigator);
$('#support').innerHTML = rows.join('');

const audio = new AudioEngine({
  onError: (m) => toast(m, 'err', 5000),
  onCodec: (c) => {
    $('#codecBadge').textContent = `codec: ${c}`;
  },
  onLevel: (seat, lvl) => {
    if (seat === 0) $('#level').style.width = `${Math.min(100, Math.round(lvl * 900))}%`;
  },
});

$('#micBtn').addEventListener('click', async () => {
  try {
    await audio.enable();
    await audio.startMic();
    audio.setCanSend(true);
    $('#micBtn').textContent = 'میکروفون روشن است';
    $('#micBtn').disabled = true;
    $('#codecBadge').textContent = `codec: ${audio.codec}`;
  } catch {
    toast('میکروفون فعال نشد.', 'err');
  }
});

$('#loopBtn').addEventListener('click', async () => {
  try {
    await audio.enable();
    if (!audio.stream) await audio.startMic();
    const t0 = performance.now();
    const chunks = [];
    audio.setCanSend(false);
    const ctx = audio.ctx;
    const dest = ctx.createMediaStreamDestination();
    const rec = new MediaRecorder(audio.stream);
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    const done = new Promise((r) => (rec.onstop = r));
    rec.start();
    await new Promise((r) => setTimeout(r, 3000));
    rec.stop();
    await done;
    const blob = new Blob(chunks, { type: 'audio/webm' });
    const url = URL.createObjectURL(blob);
    const el = new Audio(url);
    el.play();
    $('#loopResult').textContent = `ضبط ۳ ثانیه · ${(blob.size / 1024).toFixed(1)}KB · آماده پخش`;
    void t0;
    void dest;
  } catch (e) {
    toast('تست محلی ناموفق بود.', 'err');
  }
});

let net = null;
let framesIn = 0;
let framesOut = 0;
let state = null;

$('#joinBtn').addEventListener('click', async () => {
  const code = $('#roomCode').value.trim().toUpperCase();
  const name = $('#roomName').value.trim() || 'tester';
  if (!code) return toast('کد اتاق را وارد کنید.', 'err');
  await audio.enable();
  if (!audio.stream) await audio.startMic();
  audio.onSend = (buf) => {
    framesOut++;
    net?.sendBinary(buf);
  };

  net = new Net({
    onMessage: (msg) => {
      if (msg.t === 'hello') {
        audio.setSeat(msg.seat);
        net.send({ t: 'audio.ready', codec: audio.codec });
        $('#netInfo').textContent = `وصل شد — صندلی ${msg.seat}`;
      } else if (msg.t === 'state') {
        state = msg;
        audio.setCanSend(!!msg.you?.canSpeak);
        $('#netInfo').textContent = `فاز: ${msg.phase} · canSpeak: ${msg.you?.canSpeak} · rtt: ${net.rtt}ms`;
      } else if (msg.t === 'error') {
        toast(msg.message, 'err');
      }
    },
    onBinary: (buf) => {
      framesIn++;
      audio.play(buf);
    },
    onRtt: (rtt) => {
      if (state) $('#netInfo').textContent = `فاز: ${state.phase} · canSpeak: ${state.you?.canSpeak} · rtt: ${rtt}ms`;
    },
  });
  net.auth({ t: 'player.join', code, name });
});

setInterval(() => {
  $('#netStats').textContent = `فریم دریافتی: ${framesIn} · فریم ارسالی: ${framesOut} · codec: ${audio.codec}`;
}, 500);

const MAGIC = 0xa1;
const HEADER = 10;
const FRAME_SAMPLES = 960; // 20ms @ 48k
const SAMPLE_RATE = 48000;
const PCM_RATE = 16000;

function rms(floats) {
  let sum = 0;
  for (let i = 0; i < floats.length; i++) sum += floats[i] * floats[i];
  return Math.sqrt(sum / floats.length);
}

export class AudioEngine {
  constructor(opts = {}) {
    this.onSend = opts.onSend || (() => {});
    this.onLevel = opts.onLevel || (() => {});
    this.onError = opts.onError || (() => {});
    this.onCodec = opts.onCodec || (() => {});
    this.jitterMs = 90;
    this.bitrate = 24000;
    this.seat = 0;
    this.canSend = false;
    this.muted = false;
    this.ctx = null;
    this.stream = null;
    this.encoder = null;
    this.codec = 'pcm16';
    this.seq = 0;
    this.tsUs = 0;
    this.decoders = new Map();
    this.playState = new Map();
    this.decodeTs = 0;
    this.wakeLock = null;
    this.lastLevel = 0;
    this.started = false;
    this.lowBandwidth = false;
    this.enabling = null;
  }

  async enable() {
    if (this.enabling) return this.enabling;
    this.enabling = (async () => {
      if (!this.ctx) {
        this.ctx = new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: 'interactive' });
        this.master = this.ctx.createGain();
        this.master.gain.value = 1;
        this.master.connect(this.ctx.destination);
        this.remoteGain = this.ctx.createGain();
        this.remoteGain.gain.value = 1;
        this.remoteGain.connect(this.master);
        try {
          await this.ctx.audioWorklet.addModule('/js/capture-worklet.js');
        } catch (e) {
          this.onError('بارگذاری پردازشگر صدا ناموفق بود؛ فقط پخش ممکن است.');
        }
      }
      if (this.ctx.state !== 'running') {
        try {
          await Promise.race([
            this.ctx.resume(),
            new Promise((r) => setTimeout(r, 1500)),
          ]);
        } catch {
          /* ignore */
        }
      }
      await this.requestWakeLock();
    })();
    try {
      await this.enabling;
    } finally {
      this.enabling = null;
    }
  }

  async startMic() {
    await this.enable();
    if (this.stream) return;
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
        video: false,
      });
    } catch (e) {
      this.onError('دسترسی به میکروفون ممکن نشد: ' + (e?.message || e));
      throw e;
    }
    try {
      this.source = this.ctx.createMediaStreamSource(this.stream);
      this.node = new AudioWorkletNode(this.ctx, 'capture-processor');
      const silent = this.ctx.createGain();
      silent.gain.value = 0;
      this.source.connect(this.node);
      this.node.connect(silent);
      silent.connect(this.ctx.destination);
      this.node.port.onmessage = (ev) => this.handlePcm(ev.data);
    } catch (e) {
      this.onError('راه‌اندازی پردازش میکروفون ناموفق بود.');
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
      throw e;
    }
    await this.setupEncoder();
    this.started = true;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        this.ctx?.resume().catch(() => {});
        this.requestWakeLock();
      }
    });
  }

  async setupEncoder() {
    this.encoder = null;
    this.codec = 'pcm16';
    if (typeof AudioEncoder !== 'undefined') {
      const cfg = {
        codec: 'opus',
        sampleRate: SAMPLE_RATE,
        numberOfChannels: 1,
        bitrate: this.lowBandwidth ? 16000 : this.bitrate,
      };
      try {
        const support = await AudioEncoder.isConfigSupported(cfg);
        if (support.supported) {
          this.encoder = new AudioEncoder({
            output: (chunk) => this.handleChunk(chunk),
            error: () => {
              this.encoder = null;
              this.codec = 'pcm16';
              this.onCodec('pcm16');
            },
          });
          this.encoder.configure(cfg);
          this.codec = 'opus';
        }
      } catch {
        this.encoder = null;
        this.codec = 'pcm16';
      }
    }
    this.onCodec(this.codec);
  }

  setBitrate(bps) {
    this.bitrate = bps;
    if (this.encoder) {
      try {
        this.encoder.configure({
          codec: 'opus',
          sampleRate: SAMPLE_RATE,
          numberOfChannels: 1,
          bitrate: bps,
        });
      } catch {
        /* ignore */
      }
    }
  }

  setJitter(ms) {
    this.jitterMs = Math.max(30, Math.min(300, ms));
  }

  setMuted(m) {
    this.muted = !!m;
  }

  setCanSend(v) {
    this.canSend = !!v;
  }

  setSeat(n) {
    this.seat = n | 0;
  }

  handlePcm(floats) {
    const level = rms(floats);
    const now = performance.now();
    if (now - this.lastLevel > 100) {
      this.lastLevel = now;
      this.onLevel(0, level);
    }
    if (!this.canSend || this.muted) return;
    if (this.encoder) {
      this.tsUs += 20000;
      try {
        const data = new AudioData({
          format: 'f32-planar',
          sampleRate: SAMPLE_RATE,
          numberOfFrames: floats.length,
          numberOfChannels: 1,
          timestamp: this.tsUs,
          data: floats,
        });
        this.encoder.encode(data);
        data.close();
      } catch {
        /* ignore */
      }
    } else {
      const factor = Math.round(this.ctx.sampleRate / PCM_RATE) || 3;
      const outLen = Math.floor(floats.length / factor);
      const out = new Int16Array(outLen);
      for (let i = 0; i < outLen; i++) {
        let s = 0;
        for (let k = 0; k < factor; k++) s += floats[i * factor + k] || 0;
        s /= factor;
        s = Math.max(-1, Math.min(1, s));
        out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
      }
      this.tsUs += 20000;
      this.sendFrame('pcm16', new Uint8Array(out.buffer), this.tsUs / 1000);
    }
  }

  handleChunk(chunk) {
    const bytes = new Uint8Array(chunk.byteLength);
    chunk.copyTo(bytes);
    this.sendFrame('opus', bytes, chunk.timestamp / 1000);
  }

  sendFrame(codec, payload, tsMs) {
    const buf = new Uint8Array(HEADER + payload.length);
    buf[0] = MAGIC;
    buf[1] = codec === 'opus' ? 1 : 2;
    buf[2] = this.seat & 0xff;
    buf[3] = 0;
    const dv = new DataView(buf.buffer);
    dv.setUint16(4, this.seq++ & 0xffff);
    dv.setUint32(6, Math.max(0, tsMs | 0));
    buf.set(payload, HEADER);
    this.onSend(buf);
  }

  play(raw) {
    if (!this.ctx || raw.length < HEADER || raw[0] !== MAGIC) return;
    const codec = raw[1] === 1 ? 'opus' : 'pcm16';
    const seat = raw[2];
    const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const seq = dv.getUint16(4);
    const payload = raw.subarray(HEADER);
    if (!payload.length) return;

    const st = this.stateFor(seat);
    if (st.lastSeq >= 0) {
      const diff = (seq - st.lastSeq) & 0xffff;
      if (diff === 0 || diff > 30000) return;
    }
    st.lastSeq = seq;

    if (codec === 'opus') this.decodeOpus(seat, payload);
    else this.playPcm(seat, payload);
  }

  stateFor(seat) {
    let st = this.playState.get(seat);
    if (!st) {
      st = { next: 0, lastSeq: -1, lastLevel: 0 };
      this.playState.set(seat, st);
    }
    return st;
  }

  decodeOpus(seat, payload) {
    if (typeof AudioDecoder === 'undefined') return;
    let dec = this.decoders.get(seat);
    if (!dec) {
      try {
        dec = new AudioDecoder({
          output: (data) => {
            try {
              const frames = data.numberOfFrames;
              const f32 = new Float32Array(frames);
              data.copyTo(f32, { planeIndex: 0, format: 'f32-planar' });
              this.enqueue(seat, f32, 48000);
            } catch {
              /* ignore */
            } finally {
              data.close();
            }
          },
          error: () => this.decoders.delete(seat),
        });
        dec.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: 1 });
      } catch {
        return;
      }
      this.decoders.set(seat, dec);
    }
    this.decodeTs += 20000;
    try {
      dec.decode(
        new EncodedAudioChunk({
          type: 'key',
          timestamp: this.decodeTs,
          duration: 20000,
          data: payload,
        }),
      );
    } catch {
      /* ignore */
    }
  }

  playPcm(seat, payload) {
    const n = Math.floor(payload.length / 2);
    const view = new DataView(payload.buffer, payload.byteOffset, n * 2);
    const f32 = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const v = view.getInt16(i * 2, true);
      f32[i] = v < 0 ? v / 0x8000 : v / 0x7fff;
    }
    this.enqueue(seat, f32, PCM_RATE);
  }

  enqueue(seat, samples, rate) {
    if (!this.ctx || !samples.length) return;
    const st = this.stateFor(seat);
    const now = this.ctx.currentTime;
    if (!st.next || st.next < now - 0.25 || st.next > now + 0.6) {
      st.next = now + this.jitterMs / 1000;
    }
    const buffer = this.ctx.createBuffer(1, samples.length, rate);
    buffer.copyToChannel(samples, 0);
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.remoteGain);
    const start = Math.max(st.next, now + 0.004);
    try {
      src.start(start);
    } catch {
      return;
    }
    st.next = start + buffer.duration;

    const level = rms(samples);
    const t = performance.now();
    if (t - st.lastLevel > 120) {
      st.lastLevel = t;
      this.onLevel(seat, level);
    }
  }

  async requestWakeLock() {
    try {
      if ('wakeLock' in navigator && !this.wakeLock) {
        this.wakeLock = await navigator.wakeLock.request('screen');
        this.wakeLock.addEventListener('release', () => {
          this.wakeLock = null;
        });
      }
    } catch {
      /* ignore */
    }
  }

  close() {
    try {
      this.stream?.getTracks().forEach((t) => t.stop());
    } catch {
      /* ignore */
    }
    try {
      this.encoder?.close();
    } catch {
      /* ignore */
    }
    for (const d of this.decoders.values()) {
      try {
        d.close();
      } catch {
        /* ignore */
      }
    }
    this.decoders.clear();
    try {
      this.ctx?.close();
    } catch {
      /* ignore */
    }
    this.ctx = null;
    this.stream = null;
  }
}

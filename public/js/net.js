export class Net {
  constructor(handlers = {}) {
    this.h = handlers;
    this.ws = null;
    this.queue = [];
    this.authPayload = null;
    this.manualClose = false;
    this.attempt = 0;
    this.rtt = 0;
    this.connected = false;
    this.pingTimer = null;
    this.reconnectTimer = null;
    this.lastPing = 0;
  }

  connect() {
    this.manualClose = false;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    ws.onopen = () => {
      this.connected = true;
      this.attempt = 0;
      this.h.onStatus?.('connected');
      if (this.authPayload) ws.send(JSON.stringify(this.authPayload));
      for (const item of this.queue.splice(0)) ws.send(item);
      clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => {
        if (ws.readyState !== 1) return;
        this.lastPing = performance.now();
        ws.send(JSON.stringify({ t: 'ping', ts: this.lastPing }));
      }, 5000);
    };

    ws.onmessage = (ev) => {
      if (typeof ev.data !== 'string') {
        this.h.onBinary?.(new Uint8Array(ev.data));
        return;
      }
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (msg.t === 'pong') {
        this.rtt = Math.max(1, Math.round(performance.now() - msg.ts));
        this.h.onRtt?.(this.rtt);
        return;
      }
      this.h.onMessage?.(msg);
    };

    ws.onclose = () => {
      this.connected = false;
      clearInterval(this.pingTimer);
      this.h.onStatus?.('disconnected');
      if (this.manualClose) return;
      const delay = Math.min(8000, 700 * Math.pow(1.6, this.attempt++));
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = setTimeout(() => this.connect(), delay);
    };

    ws.onerror = () => {
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    };
  }

  auth(payload) {
    this.authPayload = payload;
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(payload));
    else if (!this.ws) this.connect();
  }

  send(obj) {
    const raw = JSON.stringify(obj);
    if (this.ws?.readyState === 1) this.ws.send(raw);
    else this.queue.push(raw);
  }

  sendBinary(u8) {
    if (this.ws?.readyState === 1) this.ws.send(u8);
  }

  close() {
    this.manualClose = true;
    clearInterval(this.pingTimer);
    clearTimeout(this.reconnectTimer);
    try {
      this.ws?.close();
    } catch {
      /* ignore */
    }
  }
}

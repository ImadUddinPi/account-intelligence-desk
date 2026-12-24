// Minimal WebSocket server side (RFC 6455) for one local client at a time: text messages only, no extensions.
import { createHash } from 'node:crypto';
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

/** complete the upgrade on `socket` and return { send(text), close(), onmessage, onclose } */
export function acceptWebSocket(req, socket, head) {
  const key = req.headers['sec-websocket-key'];
  if (!key || String(req.headers.upgrade).toLowerCase() !== 'websocket') { socket.destroy(); return null; }
  const accept = createHash('sha1').update(key + GUID).digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  socket.setNoDelay(true);
  const conn = { onmessage: null, onclose: null, closed: false };
  let buf = head?.length ? Buffer.from(head) : Buffer.alloc(0);
  let parts = []; // payloads of a fragmented message
  const frame = (opcode, payload) => {
    const n = payload.length;
    const h = n < 126 ? Buffer.from([0x80 | opcode, n]) : n < 65536 ? Buffer.from([0x80 | opcode, 126, n >> 8, n & 255]) : (() => { const b = Buffer.alloc(10); b[0] = 0x80 | opcode; b[1] = 127; b.writeBigUInt64BE(BigInt(n), 2); return b; })();
    socket.write(h);
    socket.write(payload);
  };
  const end = () => { if (conn.closed) return; conn.closed = true; socket.destroy(); conn.onclose?.(); };
  conn.send = (text) => { if (!conn.closed) frame(0x1, Buffer.from(text, 'utf8')); };
  conn.close = () => { if (!conn.closed) { try { frame(0x8, Buffer.alloc(0)); } catch {} end(); } };
  socket.on('data', (d) => {
    buf = buf.length ? Buffer.concat([buf, d]) : d;
    for (;;) {
      if (buf.length < 2) return;
      const fin = (buf[0] & 0x80) !== 0;
      const opcode = buf[0] & 0x0f;
      const masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f;
      let off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
      const need = off + (masked ? 4 : 0) + len;
      if (buf.length < need) return;
      let payload = buf.subarray(off + (masked ? 4 : 0), need);
      if (masked) { const m = buf.subarray(off, off + 4); payload = Buffer.from(payload); for (let i = 0; i < payload.length; i++) payload[i] ^= m[i & 3]; }
      buf = buf.subarray(need);
      if (opcode === 0x8) return end();
      if (opcode === 0x9) { frame(0xA, payload); continue; }
      if (opcode === 0xA) continue;
      parts.push(payload);
      if (fin) { const text = (parts.length === 1 ? parts[0] : Buffer.concat(parts)).toString('utf8'); parts = []; conn.onmessage?.(text); }
    }
  });
  socket.on('close', end);
  socket.on('error', end);
  return conn;
}

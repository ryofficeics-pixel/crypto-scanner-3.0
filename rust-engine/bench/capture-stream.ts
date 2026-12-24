/** Records one minute of public Binance kline_1m events (one connection, no key) through the HTTPS proxy when set. */
import { writeFileSync } from "node:fs";
import { connect as tcp, type Socket } from "node:net";
import { connect as tls } from "node:tls";
import { randomBytes } from "node:crypto";
import { loadScreen, DIR } from "./common";

const HOST = "data-stream.binance.vision", SECONDS = 60, PAIRS = 200;
const symbols = loadScreen().tickers.sort((a, b) => b.quoteVolume - a.quoteVolume).slice(0, PAIRS).map((t) => t.symbol.toLowerCase());
const path = `/stream?streams=${symbols.map((s) => `${s}@kline_1m`).join("/")}`;
const proxy = process.env.HTTPS_PROXY ? new URL(process.env.HTTPS_PROXY) : null;

function start(raw: Socket) {
  const socket = tls({ socket: raw, servername: HOST }, () => socket.write(`GET ${path} HTTP/1.1\r\nHost: ${HOST}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${randomBytes(16).toString("base64")}\r\nSec-WebSocket-Version: 13\r\n\r\n`));
  let buffer = Buffer.alloc(0), upgraded = false;
  const messages: string[] = [];
  const done = (note: string) => { writeFileSync(`${DIR}/stream.json`, JSON.stringify({ seconds: SECONDS, pairs: symbols.length, messages })); console.log(note, messages.length, "messages;", (messages.length / SECONDS).toFixed(1), "per second;", Math.round(messages.join("").length / 1024), "KB"); process.exit(messages.length ? 0 : 1); };
  socket.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    if (!upgraded) {
      const end = buffer.indexOf("\r\n\r\n"); if (end < 0) return;
      const status = buffer.subarray(0, end).toString().split("\r\n")[0];
      if (!status.includes(" 101")) return done(`refused: ${status}`);
      upgraded = true; buffer = buffer.subarray(end + 4); setTimeout(() => done("captured"), SECONDS * 1000);
    }
    for (;;) {
      if (buffer.length < 2) return;
      let length = buffer[1] & 127, offset = 2;
      if (length === 126) { if (buffer.length < 4) return; length = buffer.readUInt16BE(2); offset = 4; } else if (length === 127) { if (buffer.length < 10) return; length = Number(buffer.readBigUInt64BE(2)); offset = 10; }
      if (buffer.length < offset + length) return;
      if ((buffer[0] & 15) === 1) messages.push(buffer.subarray(offset, offset + length).toString());
      buffer = buffer.subarray(offset + length);
    }
  });
  socket.on("error", (e) => done(`error ${e.message}`));
}
if (proxy) {
  const raw = tcp(Number(proxy.port), proxy.hostname, () => raw.write(`CONNECT ${HOST}:443 HTTP/1.1\r\nHost: ${HOST}:443\r\n${proxy.username ? `Proxy-Authorization: Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString("base64")}\r\n` : ""}\r\n`));
  raw.once("data", (d) => { if (!d.toString().includes(" 200")) { console.log("proxy refused:", d.toString().split("\r\n")[0]); process.exit(1); } start(raw); });
} else { const raw = tcp(443, HOST, () => start(raw)); }

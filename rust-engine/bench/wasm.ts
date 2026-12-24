/** Thin host for the WASM build: copies Candle[] into linear memory and decodes results. No wasm-bindgen. */
import { readFileSync } from "node:fs";
import type { Candle } from "@/lib/market/types";
import type { Tf } from "./common";

export const WASM_PATH = "rust-engine/target/wasm32-unknown-unknown/release/scanner_engine.wasm";
interface Exports {
  memory: WebAssembly.Memory;
  reserve(n: number): number;
  parse(json: number, len: number, now: number, out: number): number;
  snapshot(c: number, n: number, out: number): void;
  btc_context(h1: number, n1: number, h4: number, n4: number, short: number): number;
  scan_one(a: number, na: number, b: number, nb: number, c: number, nc: number, p: number, out: number): number;
}
const MAX = 250;
export const SETUPS = ["NO_VALID_SETUP", "NEW_LISTING", "TREND_PULLBACK", "BREAKOUT_CONTINUATION", "LIQUIDITY_SWEEP_REVERSAL", "MEAN_REVERSION", "EARLY_MOMENTUM", "VOLATILITY_EXPANSION"];
export const TIERS = ["S", "A", "B", "NONE"];
export interface Params { price: number; now: number; funding: number; long: number; short: number; gate: number; lsr: number; perp: boolean }

export class Engine {
  private e: Exports;
  private slots: number[];
  private text: number;
  private p: number;
  private out: number;
  private encoder = new TextEncoder();
  constructor(bytes: Uint8Array = readFileSync(WASM_PATH)) {
    this.e = new WebAssembly.Instance(new WebAssembly.Module(bytes as BufferSource), {}).exports as unknown as Exports;
    this.slots = [0, 1, 2].map(() => this.e.reserve(MAX * 8));
    this.text = this.e.reserve(16_384); // 128 KiB
    this.p = this.e.reserve(8);
    this.out = this.e.reserve(27);
  }
  get memoryBytes() { return this.e.memory.buffer.byteLength; }
  private f64(ptr: number, n: number) { return new Float64Array(this.e.memory.buffer, ptr, n); }
  load(slot: number, candles: Candle[]): number {
    const m = this.f64(this.slots[slot], candles.length * 8);
    for (let i = 0, j = 0; i < candles.length; i++) {
      const c = candles[i];
      m[j++] = c.openTime; m[j++] = c.open; m[j++] = c.high; m[j++] = c.low; m[j++] = c.close; m[j++] = c.volume; m[j++] = c.closeTime; m[j++] = c.quoteVolume ?? NaN;
    }
    return candles.length;
  }
  parse(slot: number, json: string, now: number): number {
    const { written, read } = this.encoder.encodeInto(json, new Uint8Array(this.e.memory.buffer, this.text, 131_072));
    if (read !== json.length) throw new Error("payload larger than the 128 KiB buffer");
    return this.e.parse(this.text, written, now, this.slots[slot]);
  }
  candles(slot: number, n: number) { return this.f64(this.slots[slot], n * 8).slice(); }
  snapshot(slot: number, n: number) { this.e.snapshot(this.slots[slot], n, this.out); return this.f64(this.out, 25).slice(); }
  context(c: Tf, short: boolean) { return this.e.btc_context(this.slots[1], this.load(1, c.h1), this.slots[2], this.load(2, c.h4), short ? 1 : 0); }
  scanLoaded(n: number[], x: Params): Float64Array | null {
    this.f64(this.p, 8).set([x.price, x.now, x.funding, x.long, x.short, x.gate, x.lsr, x.perp ? 1 : 0]);
    return this.e.scan_one(this.slots[0], n[0], this.slots[1], n[1], this.slots[2], n[2], this.p, this.out) ? this.f64(this.out, 27).slice() : null;
  }
  scan(c: Tf, x: Params) { return this.scanLoaded([this.load(0, c.m15), this.load(1, c.h1), this.load(2, c.h4)], x); }
}

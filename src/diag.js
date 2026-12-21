// Live counters: time per named step and event-loop delay for this process. Read with `npm run diag`.
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { state } from './state.js';

if (!state.diag.loop) {
  state.diag.loop = monitorEventLoopDelay({ resolution: 20 });
  state.diag.loop.enable();
}

/** add one measurement (milliseconds) to the timings under `name` */
export function record(name, ms) {
  const t = state.diag.timings.get(name) ?? { n: 0, total: 0, max: 0 };
  t.n++;
  t.total += ms;
  if (ms > t.max) t.max = ms;
  state.diag.timings.set(name, t);
}

/** run fn (sync or async), recording its elapsed milliseconds under `name` */
export async function timed(name, fn) {
  const t0 = performance.now();
  try {
    return await fn();
  } finally {
    record(name, performance.now() - t0);
  }
}

const r1 = (x) => Math.round(x * 10) / 10;

export function snapshot() {
  const h = state.diag.loop;
  const timings = [...state.diag.timings].sort((a, b) => b[1].total - a[1].total).slice(0, 60)
    .map(([name, t]) => ({ name, n: t.n, totalMs: r1(t.total), avgMs: r1(t.total / t.n), maxMs: r1(t.max) }));
  return {
    pid: process.pid,
    uptimeMin: Math.round(process.uptime() / 60),
    sinceMin: Math.round((Date.now() - state.diag.since) / 60000),
    memory: Object.fromEntries(Object.entries(process.memoryUsage()).map(([k, v]) => [k, Math.round(v / 1048576)])), // MB
    loopMs: { p50: r1(h.percentile(50) / 1e6), p99: r1(h.percentile(99) / 1e6), max: r1(h.max / 1e6) },
    timings,
  };
}

export function reset() {
  state.diag.timings.clear();
  state.diag.loop.reset();
  state.diag.since = Date.now();
}

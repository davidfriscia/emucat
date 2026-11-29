// Measurement probe for the production API container, loaded with `NODE_OPTIONS=--import=<this file>` by
// test/disk-container-stress.test.ts. It changes nothing in the application: once a second it writes one JSON line to
// stderr with the main thread's event-loop delay over that second, the process memory, its thread count (the
// application's Worker threads included) and its active handles, prefixed `EMUCAT_PROBE ` so the test can find it in
// the container's log. Never part of an image or a deployment.
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { setInterval } from 'node:timers';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { isMainThread } from 'node:worker_threads';

// Worker threads may preload it too: only the main thread measures.
if (isMainThread) {
  const delay = monitorEventLoopDelay({ resolution: 10 });
  delay.enable();
  const ms = (ns) => Math.round((ns / 1e6) * 100) / 100;
  const threads = () => {
    try {
      return Number(/^Threads:\s+(\d+)/m.exec(readFileSync('/proc/self/status', 'utf8'))?.[1]);
    } catch {
      return null;
    }
  };
  const timer = setInterval(() => {
    const memory = process.memoryUsage();
    const resources = process.getActiveResourcesInfo();
    const line = {
      t: Date.now(),
      eldP50: ms(delay.percentile(50)),
      eldP99: ms(delay.percentile(99)),
      eldMax: ms(delay.max),
      rss: memory.rss,
      heapUsed: memory.heapUsed,
      external: memory.external,
      arrayBuffers: memory.arrayBuffers,
      threads: threads(),
      sockets: resources.filter((name) => name === 'TCPSocketWrap').length,
      resources: resources.length,
    };
    delay.reset();
    process.stderr.write(`EMUCAT_PROBE ${JSON.stringify(line)}\n`);
  }, 1000);
  timer.unref();
}

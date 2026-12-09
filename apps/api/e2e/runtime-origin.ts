import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { expect, vi } from 'vitest';

const image = 'nginxinc/nginx-unprivileged:1.28.0-alpine';
const configTemplate = new URL(
  '../../../deploy/nginx/browser-runtime.conf.template',
  import.meta.url,
);

function docker(...args: string[]): string {
  return execFileSync('docker', args, { encoding: 'utf8', timeout: 30_000 }).trim();
}

export function launchChromium() {
  const executablePath = process.env.EMUCAT_BROWSER_PATH;
  return executablePath
    ? chromium.launch({ executablePath })
    : chromium.launch({ channel: 'msedge' }).catch(() => chromium.launch({ channel: 'chrome' }));
}

/** Use the deployment nginx configuration with distinct loopback hostnames and no external TLS proxy. */
export async function startRuntimeOrigin(
  staticDir: string,
  appOrigin: string,
  digest: string,
  protocol: 1 | 2 | 3 = 1,
) {
  const host = '127.0.0.1';
  const container = `emucat-runtime-origin-${randomUUID()}`;
  const work = await mkdtemp(join(tmpdir(), 'emucat-runtime-origin-'));
  let started = false;
  const close = async () => {
    try {
      if (started) docker('rm', '-f', container);
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  };
  try {
    const config = (await readFile(configTemplate, 'utf8'))
      .replaceAll('@RUNTIME_HOST@', host)
      .replaceAll('@APP_ORIGIN@', appOrigin)
      .replaceAll('@LEGACY_RUNTIME_MODULE@', protocol === 3 ? '' : '|runtime\\.mjs')
      .replaceAll('@DIGEST@', digest);
    const configPath = join(work, 'runtime.conf');
    await writeFile(configPath, config);
    docker(
      'run',
      '--detach',
      '--name',
      container,
      '--publish',
      `${host}::8080`,
      '--read-only',
      '--user',
      '101:101',
      '--security-opt',
      'no-new-privileges:true',
      '--cap-drop',
      'ALL',
      '--tmpfs',
      '/tmp:size=8m,uid=101,gid=101,mode=0700',
      '--mount',
      `type=bind,source=${configPath},target=/etc/nginx/browser-runtime.conf,readonly`,
      '--mount',
      `type=bind,source=${staticDir},target=/runtime,readonly`,
      '--entrypoint',
      'nginx',
      image,
      '-c',
      '/etc/nginx/browser-runtime.conf',
      '-g',
      'daemon off;',
    );
    started = true;
    const mapping = docker('port', container, '8080/tcp');
    expect(mapping).toMatch(/^127\.0\.0\.1:\d+$/);
    const origin = `http://${mapping}`;
    const url = `${origin}/${digest}/runtime.html`;
    await vi.waitFor(
      async () => {
        const response = await fetch(url);
        expect(response.status).toBe(200);
        await response.arrayBuffer();
      },
      { timeout: 8_000 },
    );
    return { origin, url, close };
  } catch (error) {
    await close();
    throw error;
  }
}

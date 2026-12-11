import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { buildApp } from '../src/app.js';
import type { migrate } from '../src/db/migrate.js';

export async function readBuiltBrowserRelease(root: string) {
  const api = pathToFileURL(join(root, 'apps', 'api', 'dist', 'app.js')).href;
  const migration = pathToFileURL(join(root, 'apps', 'api', 'dist', 'db', 'migrate.js')).href;
  const { buildApp: build }: { buildApp: typeof buildApp } = await import(api);
  const { migrate: migrateRelease }: { migrate: typeof migrate } = await import(migration);
  const web = join(root, 'apps', 'web', 'dist');
  await stat(join(web, 'index.html'));
  return {
    build,
    migrate: migrateRelease,
    web,
    migrations: join(root, 'apps', 'api', 'migrations'),
  };
}

const contentType: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};

export async function serveFixtureFrontend(
  root: string,
  request: IncomingMessage,
  response: ServerResponse,
) {
  const path = new URL(request.url ?? '/', 'http://localhost').pathname;
  const extension = extname(path);
  const relative = extension ? path.slice(1) : 'index.html';
  if (
    !/^[a-zA-Z0-9_/.-]+$/.test(relative) ||
    relative.split('/').some((part) => part === '..' || part === '.')
  ) {
    response.writeHead(404).end();
    return;
  }
  const file = join(root, relative);
  let length: number;
  try {
    const info = await stat(file);
    if (!info.isFile()) {
      response.writeHead(404).end();
      return;
    }
    length = info.size;
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw error;
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, {
    'content-type': contentType[extname(file)] ?? 'application/octet-stream',
    'content-length': length,
    'cache-control': 'no-store',
  });
  const input = createReadStream(file);
  input.on('error', (error) => response.destroy(error));
  response.once('close', () => input.destroy());
  input.pipe(response);
}

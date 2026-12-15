#!/usr/bin/env node
// Local web server for Repo Cleanup. Listens on 127.0.0.1 only.
import { createServer } from 'node:http';
import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import * as github from './gh.mjs';

const PUBLIC = new URL('./public/', import.meta.url);
const FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
  '/fonts/familjen-grotesk-latin.woff2': ['fonts/familjen-grotesk-latin.woff2', 'font/woff2'],
  '/fonts/familjen-grotesk-latin-ext.woff2': ['fonts/familjen-grotesk-latin-ext.woff2', 'font/woff2'],
};
const HEADERS = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};

export function createApp() {
  const token = randomBytes(32).toString('hex');
  const seen = new Map(); // repo id -> repo, only what this server has listed
  let running = false;
  let stopping = false;
  let connecting = null;

  const json = (res, status, body) => {
    res.writeHead(status, { ...HEADERS, 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const fail = (res, err) => json(res, err.code === 'bad_request' ? 400 : 502, { code: err.code ?? 'unknown', message: err.message });

  // Other sites can send requests to localhost. The Host check stops DNS rebinding,
  // and the token, readable only by our own page, stops the rest.
  function trusted(req, port) {
    const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
    if (!hosts.includes(req.headers.host)) return false;
    const { origin } = req.headers;
    return !origin || hosts.some((h) => origin === `http://${h}`);
  }
  function hasToken(req) {
    const given = Buffer.from(String(req.headers['x-cleanup-token'] ?? ''));
    const want = Buffer.from(token);
    return given.length === want.length && timingSafeEqual(given, want);
  }

  async function body(req) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 1_000_000) throw new github.GhError('bad_request', 'Request is too large.');
      chunks.push(chunk);
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString());
    } catch {
      throw new github.GhError('bad_request', 'Request is not valid JSON.');
    }
  }

  async function run(req, res) {
    const bad = (message) => { throw new github.GhError('bad_request', message); };
    const { items, confirm } = (await body(req)) ?? {};
    if (!Array.isArray(items) || !items.length) bad('Nothing to do.');
    const ids = new Set();
    const jobs = items.map((item) => {
      const repo = seen.get(item?.id);
      if (!repo) bad('A repo in this list was not loaded. Refresh and try again.');
      if (!['archive', 'unarchive', 'delete'].includes(item.action)) bad('Unknown action.');
      if (!repo.admin) bad(`You do not have admin rights to ${repo.fullName}.`);
      if (ids.has(repo.id)) bad(`${repo.fullName} is listed twice.`);
      ids.add(repo.id);
      return { action: item.action, repo };
    });
    const deletes = jobs.filter((j) => j.action === 'delete').length;
    if (deletes && confirm !== `delete ${deletes}`) bad(`Type "delete ${deletes}" to confirm.`);
    if (running) return json(res, 409, { code: 'busy', message: 'Another run is still going.' });

    running = true;
    stopping = false;
    let stopped = false;
    res.on('close', () => { stopped = true; }); // closed tab
    try {
      res.writeHead(200, { ...HEADERS, 'Content-Type': 'application/x-ndjson' });
      const send = (event) => { if (!stopped) res.write(`${JSON.stringify(event)}\n`); };
      // One at a time: GitHub asks for serial writes, and Stop needs it.
      for (const { action, repo } of jobs) {
        if (stopped || stopping) break;
        send({ id: repo.id, status: 'working' });
        try {
          await github.act(action, repo);
          if (action === 'delete') seen.delete(repo.id);
          else repo.archived = action === 'archive';
          send({ id: repo.id, status: 'done' });
        } catch (err) {
          send({ id: repo.id, status: 'failed', code: err.code, message: err.message });
          if (['logged_out', 'scope', 'rate_limit', 'offline', 'gh_missing'].includes(err.code)) {
            send({ status: 'halted', message: err.message });
            break;
          }
        }
      }
      res.end();
    } finally {
      running = false;
    }
  }

  // Streams the one-time code, then the outcome. Closing the request cancels it.
  async function connect(req, res) {
    const { kind } = (await body(req)) ?? {};
    if (!['login', 'delete', 'revoke'].includes(kind)) throw new github.GhError('bad_request', 'Unknown permission.');
    connecting?.abort(); // a reloaded page starts over with a new code
    const control = connecting = new AbortController();
    res.on('close', () => control.abort());
    res.writeHead(200, { ...HEADERS, 'Content-Type': 'application/x-ndjson' });
    const send = (event) => { if (!control.signal.aborted) res.write(`${JSON.stringify(event)}\n`); };
    try {
      await github.connect(kind, { signal: control.signal, onCode: (code) => send({ status: 'code', code }) });
      send({ status: 'done' });
    } catch (err) {
      send({ status: 'failed', code: err.code, message: err.message });
    }
    res.end();
  }

  return createServer(async (req, res) => {
    try {
      if (!trusted(req, req.socket.localPort)) return json(res, 403, { code: 'forbidden', message: 'Forbidden' });
      const url = new URL(req.url, 'http://localhost');

      if (req.method === 'GET' && Object.hasOwn(FILES, url.pathname)) {
        const [file, type] = FILES[url.pathname];
        let content = await readFile(new URL(file, PUBLIC));
        if (url.pathname === '/') content = content.toString().replace('__TOKEN__', token);
        res.writeHead(200, { ...HEADERS, 'Content-Type': type });
        return res.end(content);
      }
      if (!url.pathname.startsWith('/api/')) return json(res, 404, { code: 'not_found', message: 'Not found' });
      if (!hasToken(req)) return json(res, 403, { code: 'stale_page', message: 'Repo Cleanup was restarted. Reload this page.' });

      if (req.method === 'GET' && url.pathname === '/api/session') {
        const session = await github.getSession();
        const orgs = await github.getOrgs().catch(() => []);
        return json(res, 200, { ...session, demo: github.DEMO, owners: [session.login, ...orgs] });
      }
      if (req.method === 'GET' && url.pathname === '/api/repos') {
        const owner = url.searchParams.get('owner') ?? '';
        if (!/^[a-z\d](?:[a-z\d_-]*[a-z\d])?$/i.test(owner)) throw new github.GhError('bad_request', 'Invalid owner.');
        const repos = await github.getRepos(owner);
        for (const repo of repos) seen.set(repo.id, repo);
        return json(res, 200, { repos });
      }
      if (req.method === 'POST' && url.pathname === '/api/run') return await run(req, res);
      if (req.method === 'POST' && url.pathname === '/api/connect') return await connect(req, res);
      if (req.method === 'POST' && url.pathname === '/api/stop') {
        stopping = true; // the run finishes its current repo first
        return json(res, 200, {});
      }
      return json(res, 404, { code: 'not_found', message: 'Not found' });
    } catch (err) {
      if (res.headersSent) return res.end();
      fail(res, err);
    }
  });
}

function openBrowser(url) {
  const [command, args] = {
    darwin: ['open', [url]],
    win32: ['cmd', ['/c', 'start', '', url]],
  }[process.platform] ?? ['xdg-open', [url]];
  // The address is printed anyway, so a missing opener is fine.
  spawn(command, args, { stdio: 'ignore' }).on('error', () => {});
}

// realpath because npx starts this file through a symlink.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const app = createApp();
  const want = Number(process.env.PORT ?? 4790);
  app.on('error', (err) => {
    if (err.code === 'EADDRINUSE') return app.listen(0, '127.0.0.1');
    throw err;
  });
  app.on('listening', () => {
    const url = `http://127.0.0.1:${app.address().port}`;
    if (github.DEMO) console.log('Demo: every repo is invented and GitHub is never contacted.');
    console.log(`Repo Cleanup is running at ${url}\nKeep this window open while you use it. To quit, press Ctrl+C or close this window.`);
    if (!process.env.NO_OPEN) openBrowser(url);
  });
  app.listen(want, '127.0.0.1');
}

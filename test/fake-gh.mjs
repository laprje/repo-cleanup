#!/usr/bin/env node
// Stand-in for the gh CLI, used by `npm run demo` and the tests.
// It never contacts GitHub. All repos here are invented.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';

const args = process.argv.slice(2);
if (process.env.FAKE_LOG) appendFileSync(process.env.FAKE_LOG, `${JSON.stringify(args)}\n`);
const out = (v) => process.stdout.write(typeof v === 'string' ? v : JSON.stringify(v));
const die = (msg) => { process.stderr.write(`${msg}\n`); process.exit(1); };
const wait = (ms) => new Promise((r) => setTimeout(r, Number(process.env.FAKE_DELAY ?? ms)));

const NAMES = ['react-1-mini', 'react-drills', 'node-2-afternoon', 'html-layout', 'learn-git', 'pokedex-redux', 'sql-notes',
  'weather-widget', 'dotfiles-old', 'todo-app-final-FINAL-v2', 'advent-of-code-2020', 'tiny-router', 'css-battle-answers',
  'discord-dice-bot', 'thesis-latex', 'ionic-trial', 'unity-platformer', 'portfolio-2019', 'portfolio-2022', 'empty-idea',
  'a-repository-with-an-unreasonably-long-name-that-someone-typed-in-full-without-ever-shortening-it', 'rust-raytracer',
  'homebrew-tap', 'sockets-demo', 'bcrypt-demo', 'markdown-cli', 'budget-sheet', 'recipe-scraper', 'chess-engine', 'blog'];
const ABOUT = {
  'react-1-mini': 'Mini project from week one', 'html-layout': 'Practice with grids and columns', 'sql-notes': 'Notes from an evening course on databases',
  'weather-widget': 'Shows the forecast for your town', 'todo-app-final-FINAL-v2': 'The one that finally worked', 'tiny-router': 'A very small router for web apps',
  'thesis-latex': 'Thesis source and figures', 'unity-platformer': 'Jumping game, level one only', 'portfolio-2022': 'My personal site', 'rust-raytracer': 'Draws shiny spheres, slowly',
  'markdown-cli': 'Turns Markdown into HTML from the command line', 'recipe-scraper': 'Saves recipes without the life story', blog: 'Posts and the code that builds them',
};
const YEAR = 31_557_600_000;
const iso = (yearsAgo) => new Date(Date.now() - yearsAgo * YEAR).toISOString();

function repos(owner) {
  if (owner === 'quiet-org') return [];
  return NAMES.map((name, i) => {
    const fork = [0, 1, 2, 3, 4, 5, 23, 24].includes(i);
    const quiet = Math.max(0.02, 7.3 - i * 0.25);
    const empty = name === 'empty-idea';
    return {
      id: `R_${owner}_${i}`, name, nameWithOwner: `${owner}/${name}`, url: `https://github.com/${owner}/${name}`,
      // FAKE_HOSTILE checks that descriptions cannot inject markup.
      description: process.env.FAKE_HOSTILE ? '<img src=x onerror=alert(1)>' : ABOUT[name] ?? null,
      visibility: [14, 26].includes(i) ? 'PRIVATE' : 'PUBLIC', isFork: fork, isArchived: i === 17, isEmpty: empty,
      diskUsage: empty ? 0 : Math.round(12 * 1.5 ** (i % 24)), stargazerCount: { 11: 214, 25: 3 }[i] ?? 0, forkCount: { 11: 18, 26: 1 }[i] ?? 0,
      createdAt: iso(fork && i < 3 ? quiet - 0.1 : quiet + 0.4), pushedAt: iso(quiet), viewerCanAdminister: i !== 22,
      primaryLanguage: { name: 'JavaScript' }, parent: fork ? { nameWithOwner: `bootcamp/${name}` } : null,
      defaultBranchRef: empty ? null : { target: { committedDate: iso(i === 18 ? quiet + 3 : quiet) } },
    };
  });
}

const field = (k) => args.find((a) => a.startsWith(`${k}=`))?.slice(k.length + 1);

// FAKE_STATE is a file that remembers approved logins and permissions between calls.
const { FAKE_STATE } = process.env;
const granted = FAKE_STATE && existsSync(FAKE_STATE) ? readFileSync(FAKE_STATE, 'utf8') : '';

if (args[0] === 'auth') {
  process.stderr.write('\n! First copy your one-time code: AB12-CD34\nOpen this URL to continue in your web browser: https://github.com/login/device\n');
  await wait(Number(process.env.FAKE_APPROVE ?? 2500));
  if (process.env.FAKE_DENY) die('error: access_denied');
  if (FAKE_STATE) appendFileSync(FAKE_STATE, `${args.includes('-r') ? 'revoke' : args[1]}\n`);
  process.exit(0);
}
if (process.env.FAKE_LOGGED_OUT && !granted.includes('login')) die('To get started with GitHub CLI, please run:  gh auth login');

if (args[0] === 'api' && args.at(-1) === 'user') {
  await wait(150);
  const latest = granted.trim().split('\n').filter((l) => l !== 'login').at(-1);
  const scopes = latest === 'revoke' || (process.env.FAKE_NO_DELETE && latest !== 'refresh') ? 'gist, read:org, repo' : 'delete_repo, gist, read:org, repo';
  out(`HTTP/2.0 200 OK\r\nX-Oauth-Scopes: ${scopes}\r\n\r\n{"login":"demo-user"}`);
} else if (args[1] === 'graphql') {
  await wait(500);
  const owner = field('owner');
  if (owner) out([{ data: { repositoryOwner: { repositories: { nodes: repos(owner) } } } }]);
  else out([{ data: { viewer: { organizations: { nodes: [{ login: 'demo-org' }, { login: 'quiet-org' }] } } } }]);
} else if (args[0] === 'api' && args[1].startsWith('repos/')) {
  const full = args[1].slice(6);
  const repo = repos(full.split('/')[0]).find((r) => r.nameWithOwner === full);
  if (!repo) die('gh: Not Found (HTTP 404)');
  // tiny-router plays a repo that was replaced after the list loaded.
  out({ id: repo.name === 'tiny-router' ? 'R_other' : repo.id, name: full, private: repo.visibility === 'PRIVATE', forks: repo.forkCount });
} else if (args[0] === 'repo') {
  await wait(450);
  if (args[1] === 'delete' && args[2].endsWith('/thesis-latex')) die('cannot delete: deleting this private repository also deletes its forks; pass --accept-cascading-deletion-of-private-forks');
} else die(`fake gh: unhandled ${args.join(' ')}`);

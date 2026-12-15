const $ = (id) => document.getElementById(id);
const TOKEN = document.querySelector('meta[name="cleanup-token"]').content;
const YEAR = 31_557_600_000;
const COMMANDS = { login: 'gh auth login', delete: 'gh auth refresh -h github.com -s delete_repo', revoke: 'gh auth refresh -h github.com -r delete_repo' };

const state = {
  session: null,
  owner: null,
  repos: [],
  view: 'all',
  query: '',
  minQuiet: 0,
  sort: { key: 'quiet', dir: -1 },
  marks: new Map(), // repo id -> { repo, action }; kept across views and accounts
  active: null, // repo id with keyboard focus
  history: [], // earlier versions of marks, for Undo
  reviewUndo: 0, // history length when the review opened
  seen: new Set(), // repos to delete that the review has shown
  anchor: null, // last clicked sticker, for shift-click ranges
  shown: [],
  loaded: false,
  loadId: 0,
  screen: 'list', // list, review, run, results or help
  last: null, // what the last run did
  stale: false, // the list no longer matches GitHub
};

// Helpers

/** Builds DOM nodes. Text is set as text, so repo data can't inject markup. */
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key in node && !key.startsWith('aria')) node[key] = value;
    else node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
const date = (ms) => new Date(ms).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });

function ago(ms) {
  const days = Math.max(0, (Date.now() - ms) / 86_400_000);
  if (days < 1) return 'Today';
  if (days < 60) return plural(Math.floor(days), 'day');
  if (days < 365) return plural(Math.floor(days / 30.44), 'month');
  return `${(days / 365.25).toFixed(1)} years`;
}

function size(kb) {
  if (kb < 1000) return `${kb} KB`;
  if (kb < 1_000_000) return `${(kb / 1000).toFixed(kb < 10_000 ? 1 : 0)} MB`;
  return `${(kb / 1_000_000).toFixed(1)} GB`;
}

// Forking resets the clock: upstream's old pushes say nothing about when you last used it.
const lastActive = (r) => Math.max(r.pushed, r.created);
const quietYears = (r) => (Date.now() - lastActive(r)) / YEAR;
const used = (r) => r.stars + r.forks;
/** True when a side branch was pushed long after the last commit on the main branch. */
const branchOnly = (r) => r.committed && !r.untouchedFork && r.pushed - r.committed > YEAR / 2;

async function api(path, options = {}) {
  let res;
  try {
    res = await fetch(path, { ...options, headers: { 'X-Cleanup-Token': TOKEN, ...options.headers } });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw Object.assign(new Error('Repo Cleanup is not running. Start it again, then reload this page.'), { code: 'server_down' });
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw Object.assign(new Error(body.message ?? 'Something went wrong.'), { code: body.code });
  }
  return res;
}

/** Reads a streamed response, one JSON object per line. */
async function readLines(res, onEvent) {
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += value;
    const lines = buffer.split('\n');
    buffer = lines.pop();
    lines.filter(Boolean).forEach((line) => onEvent(JSON.parse(line)));
  }
}

async function copyText(button, text) {
  const label = button.dataset.label ??= button.textContent;
  try { await navigator.clipboard.writeText(text); button.textContent = 'Copied'; } catch { button.textContent = 'Could not copy'; }
  setTimeout(() => { button.textContent = label; }, 1600);
}

/** Announces a change to screen readers. */
function announce(text) { $('live').textContent = text; }

/** Redraws, then refocuses the control with the same data-key. */
function keepFocus(container, draw, fallback) {
  const key = container.contains(document.activeElement) ? document.activeElement.dataset.key : null;
  draw();
  if (key) (container.querySelector(`[data-key="${key}"]`) ?? fallback?.())?.focus?.({ preventScroll: true });
}

// Marks and the last results survive a reload, per tab.
function save() {
  try {
    sessionStorage.setItem('repo-cleanup', JSON.stringify({ token: TOKEN, owner: state.owner, view: state.view, marks: [...state.marks.values()], last: state.last }));
  } catch { /* private windows may refuse storage, and then a reload starts fresh */ }
}

function restore() {
  try {
    const kept = JSON.parse(sessionStorage.getItem('repo-cleanup'));
    if (!kept) return;
    const ownerOf = (m) => m.repo.fullName.split('/')[0];
    // A restarted server only knows the account it loads next, so drop other accounts' marks.
    const marks = kept.token === TOKEN ? kept.marks : kept.marks.filter((m) => ownerOf(m) === kept.owner);
    Object.assign(state, { owner: kept.owner, view: VIEWS.some(([key]) => key === kept.view) ? kept.view : 'all', last: kept.last, marks: new Map(marks.map((m) => [m.repo.id, m])) });
  } catch { sessionStorage.removeItem('repo-cleanup'); }
}

function commandLine(command) {
  const copy = el('button', { type: 'button', class: 'small', onclick: () => copyText(copy, command) }, 'Copy');
  return el('div', { class: 'command' }, el('code', {}, command), copy);
}

// List

// key, label, test, explanation, and whether a new cluster starts here
const VIEWS = [
  ['all', 'All repos', () => true, 'Every repo this account owns.'],
  ['untouched', 'Unchanged forks', (r) => r.untouchedFork, 'Copies of other people’s repos that you never changed. A good place to start.'],
  ['forks', 'Forks', (r) => r.fork, 'Copies of other people’s repos. Deleting yours leaves the original alone.'],
  ['own', 'Originals', (r) => !r.fork, 'Repos that started here. This may be the only copy on GitHub.'],
  ['used', 'Starred or forked', (r) => used(r) > 0, 'Repos that someone has starred or copied. Look twice before deleting these.', true],
  ['private', 'Private', (r) => r.visibility !== 'public', 'Repos the public cannot see.'],
  ['empty', 'Empty', (r) => r.empty, 'Repos with no files in them.', true],
  ['nodesc', 'No description', (r) => !r.description, 'Repos with no description on GitHub.'],
  ['archived', 'Archived', (r) => r.archived, 'Read-only repos. A green sticker makes one editable again.'],
];

const COLUMNS = [
  { key: 'fate', label: 'Mark', class: 'c-fate' },
  { key: 'name', label: 'Repo', class: 'c-name', first: 1, value: (r) => r.name.toLowerCase() },
  { key: 'kind', label: 'Kind', class: 'c-kind', first: -1, value: (r) => (r.untouchedFork ? 2 : r.fork ? 1 : 0) },
  { key: 'quiet', label: 'No changes for', class: 'c-quiet', first: -1, value: quietYears },
  { key: 'used', label: 'Stars and forks', class: 'c-used', first: -1, value: used },
  { key: 'size', label: 'Size', class: 'c-size', first: -1, value: (r) => r.sizeKb },
];

function pickView(key) {
  state.view = key;
  if (state.screen !== 'list') show('list');
  renderViews();
  renderRows();
  toTop();
}

function renderViews() {
  keepFocus($('views'), () => $('views').replaceChildren(...VIEWS.map(([key, label, test, , cluster]) => el('button', {
    type: 'button', 'data-key': key, class: cluster && 'cluster', 'aria-current': state.view === key ? 'true' : null, disabled: !state.loaded,
    onclick: () => pickView(key),
  }, el('span', {}, label), el('span', {}, state.loaded ? String(state.repos.filter(test).length) : '')))));
}

/** The line under the search: what the view holds, or where to start. */
function renderAbout() {
  const start = state.view === 'all' && !state.marks.size && !state.query && state.repos.filter((r) => r.untouchedFork && !r.archived).length;
  if (!state.repos.length) $('about').replaceChildren();
  else if (start) {
    if ($('about').dataset.start === String(start) && $('about').firstElementChild) return;
    $('about').replaceChildren('Not sure where to start? Try ', el('button', { type: 'button', class: 'link', onclick: () => { pickView('untouched'); focusList(); } }, `Unchanged forks (${start})`), ', copies of other people’s repos that you never changed.');
  } else $('about').replaceChildren(VIEWS.find(([key]) => key === state.view)[3]);
  $('about').dataset.start = start;
}

function renderHead() {
  $('head').replaceChildren(...COLUMNS.map((col) => {
    const sorted = state.sort.key === col.key;
    return el('th', { class: col.class, scope: 'col', 'aria-sort': sorted ? (state.sort.dir > 0 ? 'ascending' : 'descending') : null },
      col.value ? el('button', {
        type: 'button',
        onclick: () => {
          state.sort = { key: col.key, dir: sorted ? -state.sort.dir : col.first };
          renderHead();
          renderRows();
          $('head').querySelector('[aria-sort] button').focus();
        },
      }, col.label, icon('sort')) : col.label);
  }));
}

function visibleRepos() {
  const test = VIEWS.find(([key]) => key === state.view)[2];
  const words = state.query.toLowerCase().split(/\s+/).filter(Boolean);
  const { value } = COLUMNS.find((c) => c.key === state.sort.key);
  return state.repos
    .filter((r) => test(r) && quietYears(r) >= state.minQuiet)
    .filter((r) => {
      const text = `${r.name} ${r.description} ${r.language ?? ''}`.toLowerCase();
      return words.every((w) => text.includes(w));
    })
    .map((r) => [value(r), r])
    .sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : 0) * state.sort.dir || x.name.localeCompare(y.name))
    .map(([, r]) => r);
}

const storeAction = (repo) => (repo.archived ? 'unarchive' : 'archive');
const VERB = { archive: 'Archive', unarchive: 'Unarchive', delete: 'Delete' };

function sticker(repo, action) {
  return el('button', {
    type: 'button', class: `sticker ${action}`, disabled: !repo.admin, 'data-action': action,
    'aria-label': `${VERB[action]} ${repo.name}`,
    title: repo.admin ? VERB[action] : 'You need admin rights to change this repo',
  }, icon(action));
}

function row(repo, longest) {
  const years = quietYears(repo);
  const details = [`Last push ${date(repo.pushed)}`, repo.committed && `last commit on the main branch ${date(repo.committed)}`, `created ${date(repo.created)}`].filter(Boolean).join(', ');
  const bar = el('i');
  bar.style.width = `calc((100% - var(--label)) * ${Math.max(0.005, years / longest)})`;
  const kind = repo.untouchedFork ? 'Unchanged fork' : repo.fork ? 'Fork' : 'Original';
  const users = [repo.stars && plural(repo.stars, 'star'), repo.forks && plural(repo.forks, 'fork')].filter(Boolean).join(', ');
  const weight = repo.empty ? 'Empty' : size(repo.sizeKb);
  return el('tr', { 'data-id': repo.id },
    el('td', { class: 'c-fate' }, el('div', { class: 'stickers' }, sticker(repo, storeAction(repo)), sticker(repo, 'delete'))),
    el('td', { class: 'c-name' }, el('div', { class: 'title' },
      el('a', { class: 'name', href: repo.url, target: '_blank', rel: 'noreferrer', title: repo.name }, repo.name),
      repo.visibility !== 'public' && el('span', { class: 'tag' }, repo.visibility === 'private' ? 'Private' : 'Internal'),
      repo.archived && el('span', { class: 'tag' }, 'Archived'),
      !repo.admin && el('span', { class: 'tag', title: 'Only an admin of this repo can archive or delete it' }, 'View only'),
      repo.description && el('span', { class: 'desc', title: repo.description }, repo.description)),
      // Stands in for the columns that narrower windows drop: kind first, then the rest.
      el('span', { class: 'meta' }, kind, el('span', { class: 'rest' }, `, ${[users, weight].filter(Boolean).join(', ')}`))),
    el('td', { class: 'c-kind', title: repo.parent && `Forked from ${repo.parent}` }, kind),
    el('td', { class: 'c-quiet', title: details },
      el('div', { class: 'quiet' }, bar, el('span', {}, ago(lastActive(repo)),
        branchOnly(repo) && el('span', { class: 'muted' }, 'main ', el('span', { class: 'wide' }, 'branch '), ago(repo.committed))))),
    el('td', { class: 'c-used' }, users),
    el('td', { class: 'c-size' }, weight));
}

function renderRows() {
  if (!state.loaded) return; // keep the skeleton or error message in place
  state.shown = visibleRepos();
  if (!state.shown.some((r) => r.id === state.active)) state.active = state.shown[0]?.id ?? null;
  state.anchor = null;
  const longest = Math.max(1, ...state.repos.map(quietYears));
  $('rows').replaceChildren(...state.shown.map((r) => row(r, longest)));
  const total = state.shown.reduce((sum, r) => sum + r.sizeKb, 0);
  $('shown').textContent = state.shown.length ? `${plural(state.shown.length, 'repo')}, ${size(total)}` : '0 repos';

  if (!state.shown.length) {
    if (state.repos.length) {
      showMessage('No repos match', 'Nothing in this view fits your search and time.', el('button', {
        type: 'button', class: 'secondary',
        onclick: () => {
          Object.assign(state, { view: 'all', query: '', minQuiet: 0 });
          $('search').value = '';
          $('quiet').value = '0';
          renderViews();
          renderRows();
          focusList();
        },
      }, 'Show all repos'));
    } else showMessage(`${state.owner} has no repos`, 'There is nothing to sort here.');
  } else showMessage(null);
  syncMarks();
}

function showMessage(title, text, ...extra) {
  $('list').classList.remove('blocked');
  $('message').hidden = !title;
  document.querySelector('#scroll table').hidden = Boolean(title);
  if (title) $('message').replaceChildren(el('h2', { tabIndex: -1 }, title), el('p', {}, text), ...extra.filter(Boolean));
}

const rowOf = (id) => $('rows').querySelector(`tr[data-id="${CSS.escape(id)}"]`);

/** Reflects marks and the active row onto existing rows, without rebuilding them. */
function syncMarks() {
  const shown = new Map(state.shown.map((r) => [r.id, r]));
  for (const tr of $('rows').children) {
    if (!tr.dataset.id) continue;
    const action = state.marks.get(tr.dataset.id)?.action;
    const active = tr.dataset.id === state.active;
    if (action) tr.dataset.fate = action;
    else delete tr.dataset.fate;
    tr.classList.toggle('active', active);
    const repo = shown.get(tr.dataset.id);
    tr.setAttribute('aria-label', `${repo.name}, no changes for ${ago(lastActive(repo))}${action ? `, marked to ${action}` : ''}`);
    tr.tabIndex = active ? 0 : -1;
    for (const b of tr.querySelectorAll('.sticker')) {
      b.setAttribute('aria-pressed', String(b.dataset.action === action));
      b.tabIndex = active ? 0 : -1;
    }
    tr.querySelector('.name').tabIndex = active ? 0 : -1;
  }
  for (const b of $('mark-all').children) {
    const { all } = b.dataset;
    const { repos, done } = bulk(all);
    b.disabled = !repos.length;
    b.lastChild.textContent = !repos.length ? `Mark all to ${all}` : done ? `Unmark ${repos.length === 1 ? 'this one' : `all ${repos.length}`}` : `Mark ${repos.length === 1 ? 'this one' : `all ${repos.length}`} to ${all}`;
  }
  renderAbout();
  renderPiles();
  save();
}

/** The shown repos a bulk button would mark, and whether they already all have that mark. */
function bulk(action) {
  const repos = state.shown.filter((r) => r.admin && (action === 'delete' || !r.archived));
  return { repos, done: repos.length > 0 && repos.every((r) => state.marks.get(r.id)?.action === action) };
}

function counts() {
  const n = { archive: 0, unarchive: 0, delete: 0 };
  for (const { action } of state.marks.values()) n[action] += 1;
  return n;
}

const key = (action) => el('span', { class: `state ${action}` }, icon(action));

function renderPiles() {
  const n = counts();
  const total = state.marks.size;
  const elsewhere = [...state.marks.values()].filter((m) => m.repo.fullName.split('/')[0].toLowerCase() !== state.owner?.toLowerCase()).length;
  const pile = (action) => n[action] > 0 && el('span', { class: 'pile' }, key(action), `${n[action]} to ${action}`);
  const undo = state.history.length > 0 && el('button', { type: 'button', class: 'text', 'data-key': 'undo', onclick: undoLast }, 'Undo');
  keepFocus($('piles'), () => $('piles').replaceChildren(...(total ? [
    pile('archive'), pile('unarchive'), pile('delete'),
    elsewhere > 0 && el('span', {}, `${elsewhere} in other accounts`),
    el('div', { class: 'spacer side' }, undo,
      el('button', { type: 'button', class: 'text', 'data-key': 'clear', onclick: () => { remember(); state.marks.clear(); syncMarks(); announce('All marks cleared.'); $('piles').querySelector('[data-key=undo]').focus(); } }, 'Clear marks'),
      el('button', { type: 'button', class: 'primary', 'data-key': 'review', onclick: openReview }, `Review ${plural(total, 'repo')}`)),
  ] : [
    el('p', { class: 'legend' }, key('archive'), el('span', {}, el('b', {}, 'Archive'), ' keeps a repo but makes it read-only. You can undo it.')),
    el('p', { class: 'legend' }, key('delete'), el('span', {}, el('b', {}, 'Delete'), ' removes it from GitHub. You check the list before anything changes.')),
    undo && el('div', { class: 'spacer side' }, undo),
  ]).filter(Boolean)), () => { focusList(); });
}

/** Saves marks for Undo. Call before each change. */
function remember() {
  state.history.push(new Map(state.marks));
  if (state.history.length > 100) state.history.shift();
}

function undoLast() {
  if (!state.history.length) return;
  state.marks = state.history.pop();
  syncMarks();
  announce(`Undone. ${tally()}`);
}

/** Totals as text, for announcements. */
function tally() {
  const n = counts();
  return ORDER.filter((a) => n[a]).map((a) => `${n[a]} to ${a}`).join(', ') || 'Nothing marked.';
}

function mark(repo, action) {
  if (!repo.admin) return;
  if (action) state.marks.set(repo.id, { repo, action });
  else state.marks.delete(repo.id);
}

function focusRow(index) {
  const repo = state.shown[Math.max(0, Math.min(index, state.shown.length - 1))];
  if (!repo) return;
  state.active = repo.id;
  syncMarks();
  const tr = rowOf(repo.id);
  tr.focus({ preventScroll: true });
  tr.scrollIntoView({ block: 'nearest' });
}

$('rows').addEventListener('click', (e) => {
  const tr = e.target.closest('tr[data-id]');
  if (!tr) return;
  state.active = tr.dataset.id;
  const button = e.target.closest('.sticker');
  if (button) {
    const index = state.shown.findIndex((r) => r.id === tr.dataset.id);
    const { action } = button.dataset;
    const turnOn = state.marks.get(tr.dataset.id)?.action !== action;
    const from = e.shiftKey && state.anchor !== null ? state.anchor : index;
    remember();
    for (const repo of state.shown.slice(Math.min(from, index), Math.max(from, index) + 1)) {
      mark(repo, turnOn ? (action === 'delete' ? 'delete' : storeAction(repo)) : null);
    }
    state.anchor = index;
    const changed = Math.abs(from - index) + 1;
    syncMarks();
    announce(`${changed > 1 ? plural(changed, 'repo') : state.shown[index].name} ${turnOn ? `marked to ${action}` : 'unmarked'}. ${tally()}`);
  } else syncMarks();
});

// Keys work anywhere on the list unless you are typing or on another control.
document.addEventListener('keydown', (e) => {
  if (state.screen !== 'list' || !state.loaded || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
  if (e.target.closest('input, select') || (e.target.closest('button, a') && !e.target.closest('#rows'))) return;
  if (e.key === '/') { e.preventDefault(); return $('search').focus(); }
  const index = state.shown.findIndex((r) => r.id === state.active);
  const inRows = Boolean(document.activeElement.closest?.('#rows'));
  const key = e.key.toLowerCase();
  if (key === 'u') undoLast();
  else if (key === 'r') openReview();
  else if (!state.shown.length) return;
  else if (key === 'arrowdown') focusRow(inRows ? index + 1 : index);
  else if (key === 'arrowup') focusRow(inRows ? index - 1 : index);
  else if (key === 'home') focusRow(0);
  else if (key === 'end') focusRow(state.shown.length - 1);
  else if (['a', 'd', 'k'].includes(key)) {
    // The first press only shows which repo the keys act on.
    if (!inRows) focusRow(index);
    else {
      const repo = state.shown[index];
      const action = { a: storeAction(repo), d: 'delete', k: null }[key];
      if (repo.admin && state.marks.get(repo.id)?.action !== (action ?? undefined)) {
        remember();
        mark(repo, action);
        announce(`${repo.name} ${action ? `marked to ${action}` : 'kept'}. ${tally()}`);
      }
      focusRow(index + 1);
    }
  } else return;
  e.preventDefault();
});

$('mark-all').addEventListener('click', (e) => {
  const action = e.target.closest('button')?.dataset.all;
  if (!action) return;
  const { repos, done } = bulk(action);
  remember();
  for (const repo of repos) mark(repo, done ? null : action);
  syncMarks();
  announce(`${plural(repos.length, 'repo')} ${done ? 'unmarked' : `marked to ${action}`}. ${tally()}`);
});

$('search').addEventListener('input', (e) => { state.query = e.target.value; renderRows(); });
$('quiet').addEventListener('change', (e) => { state.minQuiet = Number(e.target.value); renderRows(); });
$('refresh').addEventListener('click', () => { if (state.screen !== 'list') show('list'); start(); });
$('owner').addEventListener('change', (e) => { state.owner = e.target.value; if (state.screen !== 'list') show('list'); toTop(); loadRepos(); });

// Screens

const TITLES = { list: 'Repo Cleanup', review: 'Review, Repo Cleanup', run: 'Working, Repo Cleanup', results: 'Results, Repo Cleanup', help: 'How it works, Repo Cleanup' };
let listScroll = 0;

/** Review, run and results share #review. */
function show(screen) {
  if (state.screen === 'list') listScroll = window.scrollY;
  state.screen = screen;
  $('list').hidden = screen !== 'list';
  $('help').hidden = screen !== 'help';
  $('review').hidden = !['review', 'run', 'results'].includes(screen);
  document.body.classList.toggle('reviewing', screen !== 'list');
  document.title = TITLES[screen];
  $('help-open').setAttribute('aria-expanded', String(screen === 'help'));
  renderLastButton();
  window.scrollTo(0, screen === 'list' ? listScroll : 0);
}

function toTop() {
  $('scroll').scrollTop = 0;
  listScroll = 0;
  window.scrollTo(0, 0);
}

/** Puts focus back on the repo you were on, or on the message when there is no list. */
function focusList() {
  if (state.screen !== 'list') return;
  const tr = state.active && rowOf(state.active);
  if (tr && !document.querySelector('#scroll table').hidden) tr.focus({ preventScroll: true });
  else if (!$('message').hidden) $('message').querySelector('h2').focus();
  else $('search').focus({ preventScroll: true });
}

function backToList() {
  if (state.screen === 'run') return;
  if (state.screen === 'list') return;
  show('list');
  if (state.stale) { state.stale = false; start({ focus: true }); } else { renderRows(); focusList(); }
}

// Help returns to the screen and control it was opened from.
let beforeHelp = { screen: 'list', focus: null };

function openHelp() {
  if (state.screen === 'help') return closeHelp();
  beforeHelp = { screen: state.screen, focus: document.activeElement, scroll: window.scrollY };
  show('help');
  $('help').querySelector('h2').focus();
}

function closeHelp() {
  if (state.screen !== 'help') return;
  show(beforeHelp.screen);
  window.scrollTo(0, beforeHelp.scroll);
  if (beforeHelp.focus?.isConnected && beforeHelp.focus.offsetParent) beforeHelp.focus.focus({ preventScroll: true });
  else if (beforeHelp.screen === 'list') focusList();
  else $('review').querySelector('h2').focus();
}

$('help-open').addEventListener('click', openHelp);
$('help-close').addEventListener('click', closeHelp);
$('help').addEventListener('click', (e) => {
  const button = e.target.closest('button[data-copy]');
  if (button) copyText(button, button.dataset.copy);
});

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.defaultPrevented || e.target.closest('select')) return;
  if (state.screen === 'help') closeHelp();
  else if (['review', 'results'].includes(state.screen)) backToList();
  else return;
  e.preventDefault();
});

// Review

/** Deleting a private repo also deletes its forks, so the server refuses. */
const cannotDelete = (repo) => repo.visibility !== 'public' && repo.forks > 0;

/** Reasons to look again before deleting. Kept few so they stand out. */
function warnings(repo) {
  return [
    repo.stars > 0 && plural(repo.stars, 'star'),
    repo.forks > 0 && `forked by ${repo.forks === 1 ? '1 other' : `${repo.forks.toLocaleString()} others`}`,
    repo.visibility !== 'public' && repo.visibility,
    quietYears(repo) < 1 && (ago(lastActive(repo)) === 'Today' ? 'changed today' : `changed ${ago(lastActive(repo))} ago`),
  ].filter(Boolean);
}

/** Context that applies to most repos, shown quietly. */
function note(repo) {
  if (repo.empty) return 'Empty';
  if (!repo.fork) return 'Not a fork, so this may be the only copy on GitHub';
  return repo.untouchedFork ? 'Fork you never changed' : 'Fork with pushes since you made it';
}

const ORDER = ['delete', 'archive', 'unarchive'];
const PAST = { archive: 'archived', unarchive: 'unarchived', delete: 'deleted' };
const capital = (text) => text[0].toUpperCase() + text.slice(1);

function openReview() {
  if (!state.marks.size) return;
  state.reviewUndo = state.history.length;
  show('review');
  renderReview();
  $('review').querySelector('.sheet').scrollTop = 0;
  $('review').querySelector('h2').focus();
}

function reviewItem({ repo, action }, side, text) {
  const age = ago(lastActive(repo));
  const warned = action === 'delete' && quietYears(repo) < 1; // the warning already gives the age
  const facts = [!warned && (age === 'Today' ? 'Changed today' : `No changes for ${age}`), repo.empty ? null : size(repo.sizeKb)].filter(Boolean).join(', ');
  const why = action === 'delete' ? warnings(repo).join('; ') : '';
  return el('li', { class: action, 'data-id': repo.id },
    el('span', { class: 'state' }, icon(action)),
    el('div', { class: 'item' },
      el('div', { class: 'title' },
        el('a', { class: 'name', href: repo.url, target: '_blank', rel: 'noreferrer' }, repo.fullName),
        repo.description && el('span', { class: 'desc', title: repo.description }, repo.description)),
      el('span', { class: 'flags' }, text ?? [why && el('b', {}, `${capital(why)}. `), facts && `${facts}. `, action === 'delete' && `${note(repo)}.`])),
    side);
}

function group(action, heading, items, { extra, about, item }) {
  return items.length > 0 && el('section', { class: 'group' },
    el('div', { class: 'group-head' }, el('i', { class: `dot ${action}` }), el('h3', {}, heading), extra),
    about && el('p', { class: 'group-about' }, about),
    el('ul', {}, items.map(item)));
}

/** Sorts the marked repos into what can run and what cannot. */
function plan() {
  const items = [...state.marks.values()];
  const refused = items.filter((i) => i.action === 'delete' && cannotDelete(i.repo));
  const deletes = items.filter((i) => i.action === 'delete' && !cannotDelete(i.repo));
  const risky = deletes.filter((i) => warnings(i.repo).length).sort((a, b) => used(b.repo) - used(a.repo));
  const plain = deletes.filter((i) => !warnings(i.repo).length);
  const of = (action) => items.filter((i) => i.action === action);
  return { items, refused, risky, plain, deletes, archive: of('archive'), unarchive: of('unarchive') };
}

function reviewIntro(p) {
  if (p.deletes.length) return 'Deleting removes the files, issues and wiki from GitHub. GitHub can restore some deleted repos for 90 days, but not all of them.';
  if (p.archive.length) return 'Archived repos stay on GitHub but become read-only. You can unarchive them at any time.';
  if (p.unarchive.length) return 'Unarchived repos can be changed again.';
  return '';
}

let stopWatching = () => {};

function renderReview(focusSelector) {
  stopWatching();
  const p = plan();
  if (!p.items.length) return backToList();
  const scroll = $('review').querySelector('.sheet')?.scrollTop ?? 0;
  const n = p.deletes.length;
  const runnable = [...p.unarchive, ...p.archive, ...p.risky, ...p.plain]; // what can be undone goes first

  const keep = (i, extra) => el('div', { class: 'side' }, extra, el('button', {
    type: 'button', class: 'small', 'aria-label': `Keep ${i.repo.name}`,
    onclick: () => {
      const buttons = [...$('review').querySelectorAll('li .small')];
      const at = buttons.indexOf(document.activeElement);
      remember();
      mark(i.repo, null);
      renderReview();
      if (state.screen === 'review') ([...$('review').querySelectorAll('li .small')][Math.max(0, at)] ?? $('review').querySelector('h2')).focus();
    },
  }, 'Keep'));
  const archiveInstead = (list) => list.some((i) => !i.repo.archived) && el('button', {
    type: 'button', class: 'small',
    onclick: () => {
      remember();
      for (const i of list) if (!i.repo.archived) mark(i.repo, 'archive');
      renderReview('h2');
    },
  }, list.length === 1 ? 'Archive it instead' : 'Archive these instead');
  const item = (i) => reviewItem(i, keep(i));

  const sheet = el('div', { class: 'sheet', tabIndex: 0, role: 'region', 'aria-label': 'Repos to check' },
    n > 0 && state.session.canDelete === false && permission(),
    group('delete', `${plural(p.refused.length, 'repo')} cannot be deleted here`, p.refused, {
      about: 'Deleting a private repo also deletes other people’s forks of it. Archive it instead, or open it and delete it on GitHub.',
      extra: archiveInstead(p.refused), item,
    }),
    group('delete', `Look again: ${plural(p.risky.length, 'repo')} to delete`, p.risky, { extra: archiveInstead(p.risky), item }),
    group('delete', `Delete ${plural(p.plain.length, p.risky.length ? 'more repo' : 'repo')}`, p.plain, { extra: archiveInstead(p.plain), item }),
    group('archive', `Archive ${plural(p.archive.length, 'repo')}`, p.archive, { item }),
    group('unarchive', `Unarchive ${plural(p.unarchive.length, 'repo')}`, p.unarchive, { item }),
    el('div', { class: 'end' }));

  const foot = el('form', { class: 'confirm' });
  $('review').replaceChildren(
    el('header', { class: 'review-head' }, el('h2', { tabIndex: -1 }, `Check ${plural(p.items.length, 'repo')} before anything changes`), el('p', {}, reviewIntro(p))),
    sheet, foot);
  sheet.scrollTop = scroll;
  fillConfirm(foot, sheet, p, runnable);
  if (focusSelector) $('review').querySelector(focusSelector)?.focus();
}

/** The bottom bar of the review. Deleting unlocks once every repo to delete has been on screen. */
function fillConfirm(foot, sheet, p, runnable) {
  const n = p.deletes.length;
  const phrase = `delete ${n}`;
  const back = el('button', { type: 'button', class: 'secondary', onclick: backToList }, 'Back to the list');
  const undo = state.history.length > state.reviewUndo && el('button', {
    type: 'button', class: 'text', onclick: () => { state.marks = state.history.pop(); save(); renderReview('h2'); },
  }, 'Undo');
  const fill = (...nodes) => foot.replaceChildren(...[...nodes, el('div', { class: 'spacer side' }, undo, back)].filter(Boolean));
  const parts = [[n, 'delete'], [p.archive.length, 'archive'], [p.unarchive.length, 'unarchive']].filter(([count]) => count).map(([count, verb]) => `${verb} ${count}`);
  const label = parts.length ? capital(parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0]) : '';

  if (!runnable.length) return fill(el('p', {}, 'Nothing here can run. Archive these repos or keep them.'));
  if (n && state.session.canDelete === false) return fill(el('p', {}, 'Allow deleting above to continue.'));

  const ready = () => {
    const go = el('button', { type: 'submit', class: `primary${n ? ' danger' : ''}`, disabled: n > 0 }, label);
    const hint = el('span', { class: 'hint', role: 'status', id: 'phrase-hint' });
    const complain = (wrong) => { hint.textContent = wrong ? `Type ${phrase} exactly` : ''; };
    const typed = () => input.value.trim().toLowerCase();
    const input = n > 0 && el('input', {
      type: 'text', id: 'phrase', autocomplete: 'off', spellcheck: false, autocapitalize: 'off', 'aria-describedby': 'phrase-hint',
      oninput: () => { go.disabled = typed() !== phrase; complain(!phrase.startsWith(typed())); },
      onkeydown: (e) => { if (e.key === 'Enter' && typed() !== phrase) { e.preventDefault(); complain(true); } },
    });
    foot.onsubmit = (e) => { e.preventDefault(); if (!go.disabled) startRun(runnable, n ? phrase : undefined); };
    fill(input && el('label', {}, el('span', {}, 'Type ', el('b', {}, phrase), ' to confirm'), input), go, hint);
    return input || go;
  };
  foot.onsubmit = (e) => e.preventDefault();
  if (!n || p.deletes.every((i) => state.seen.has(i.repo.id))) return ready();

  const left = el('p', { role: 'status' });
  const more = el('button', {
    type: 'button', class: 'primary',
    onclick: () => {
      const target = sheet.scrollHeight > sheet.clientHeight + 1 ? sheet : window;
      const height = target === window ? window.innerHeight - foot.offsetHeight : sheet.clientHeight;
      target.scrollBy({ top: height * 0.85, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
    },
  }, 'Show more');
  fill(left, more);

  // Works for both layouts: the list scrolling inside the window, or the whole page scrolling.
  const rows = [...sheet.querySelectorAll('li.delete')].filter((li) => p.deletes.some((i) => i.repo.id === li.dataset.id));
  let pending = false;
  const look = () => {
    pending = false;
    if (state.screen !== 'review' || !foot.isConnected) return;
    const bottom = foot.getBoundingClientRect().top;
    for (const li of rows) if (li.getBoundingClientRect().bottom <= bottom + 4) state.seen.add(li.dataset.id);
    const hidden = rows.filter((li) => !state.seen.has(li.dataset.id)).length;
    if (hidden) {
      const text = `${plural(hidden, 'more repo')} to check below.`;
      if (left.textContent !== text) left.textContent = text;
      return;
    }
    stopWatching();
    const hadFocus = document.activeElement === more;
    const field = ready();
    if (hadFocus) field.focus({ preventScroll: true });
  };
  const queue = () => { if (!pending) { pending = true; requestAnimationFrame(look); } };
  document.addEventListener('scroll', queue, { capture: true, passive: true });
  window.addEventListener('resize', queue);
  stopWatching = () => { document.removeEventListener('scroll', queue, { capture: true }); window.removeEventListener('resize', queue); stopWatching = () => {}; };
  look();
}

function permission() {
  return el('section', { class: 'permission' },
    el('h3', {}, 'Allow deleting first'),
    el('p', {}, 'GitHub asks for one extra approval before repos can be deleted this way. Approving does not delete anything yet. It stays on for GitHub CLI on this computer until you take it away, and Repo Cleanup offers that when you finish.'),
    connectSteps('delete', 'Allow deleting', async () => {
      state.session = await (await api('/api/session')).json();
      if (state.session.canDelete === false) throw new Error('GitHub has not given permission yet.');
      if (state.screen === 'review') renderReview('.confirm input, .confirm .primary');
      else if (beforeHelp.screen === 'review') renderReview();
    }));
}

/** GitHub's one-time code flow. `check` runs after approval and throws if GitHub still says no. */
function connectSteps(kind, label, check) {
  const box = el('div', { class: 'connect' });
  let control;

  const idle = (problem) => {
    const go = el('button', { type: 'button', class: kind === 'revoke' ? 'secondary' : 'primary', onclick: begin }, problem ? 'Get a new code' : label);
    const recheck = el('button', { type: 'button', class: 'secondary', onclick: () => finish(recheck) }, 'I ran it, check again');
    box.replaceChildren(
      ...(problem ? [el('p', { class: 'problem', role: 'alert' }, problem)] : []), go,
      el('details', {}, el('summary', {}, 'Use a terminal instead'), commandLine(COMMANDS[kind]), recheck));
    return go;
  };
  const cancel = () => { control.abort(); idle().focus(); };

  async function finish(button) {
    if (button) { button.disabled = true; button.textContent = 'Checking'; }
    try { await check(); } catch (err) { idle(err.message).focus(); }
  }

  function showCode(code) {
    const copied = el('span', { class: 'muted', role: 'status' });
    const copy = async () => {
      try { await navigator.clipboard.writeText(code); copied.textContent = 'Copied'; } catch { copied.textContent = 'Select the code to copy it'; }
    };
    const open = el('a', { class: 'primary', href: 'https://github.com/login/device', target: '_blank', rel: 'noreferrer', onclick: copy }, 'Copy code and open GitHub');
    box.replaceChildren(
      el('ol', { class: 'steps' },
        el('li', {}, 'Your one-time code is ', el('code', { class: 'code' }, code), copied),
        el('li', {}, 'Open GitHub, sign in if it asks, and paste the code.'),
        el('li', {}, 'Approve “GitHub CLI”, then come back to this page.')),
      el('div', { class: 'actions' }, open, el('button', { type: 'button', class: 'secondary', onclick: cancel }, 'Cancel')),
      el('p', { class: 'waiting', role: 'status' }, 'Waiting for you to approve it on GitHub. This page carries on by itself.'));
    open.focus();
  }

  async function begin() {
    control?.abort();
    const mine = control = new AbortController();
    box.replaceChildren(el('p', { class: 'waiting', role: 'status', tabIndex: -1 }, 'Asking GitHub for a code'));
    box.firstChild.focus();
    let last;
    try {
      const res = await api('/api/connect', { method: 'POST', signal: mine.signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind }) });
      await readLines(res, (event) => { last = event; if (event.status === 'code') showCode(event.code); });
      if (last?.status !== 'done') throw new Error(last?.message ?? 'Repo Cleanup lost the connection to GitHub.');
      box.replaceChildren(el('p', { class: 'waiting', role: 'status' }, 'Approved. One moment.'));
      await finish();
    } catch (err) {
      if (!mine.signal.aborted) idle(err.message).focus();
    } finally {
      if (control === mine) control = null;
    }
  }

  // Escape cancels the code before it leaves the screen.
  box.addEventListener('keydown', (e) => { if (e.key === 'Escape' && control) { e.preventDefault(); cancel(); } });
  idle();
  return box;
}

// Run

async function startRun(jobs, confirm) {
  stopWatching();
  const run = { results: new Map(), halted: null, stopped: false };
  state.history = [];
  $('rail').inert = true;

  const heading = el('h2', { tabIndex: -1 }, `Working through ${plural(jobs.length, 'repo')}`);
  const status = el('p', { role: 'status' }, 'Starting');
  const stop = el('button', {
    type: 'button', class: 'secondary',
    onclick: () => {
      run.stopped = true;
      stop.disabled = true;
      stop.textContent = 'Stopping after this repo';
      api('/api/stop', { method: 'POST' }).catch(() => {}); // a lost server shows up in the run itself
    },
  }, 'Stop after this repo');
  const item = (job) => {
    const li = reviewItem(job, el('span', { class: 'muted' }, 'Waiting'), '');
    li.dataset.status = 'waiting';
    return li;
  };
  $('review').replaceChildren(el('header', { class: 'review-head' }, heading, status),
    el('div', { class: 'sheet' }, ORDER.toReversed().map((action) => {
      const list = jobs.filter((j) => j.action === action);
      return group(action, `${capital(action)} ${plural(list.length, 'repo')}`, list, { item });
    })), el('div', { class: 'confirm' }, stop));
  show('run');
  heading.focus();

  const byId = new Map(jobs.map((j) => [j.repo.id, j]));
  const onEvent = (event) => {
    if (event.status === 'halted') { run.halted = event.message; return; }
    const job = byId.get(event.id);
    const li = $('review').querySelector(`li[data-id="${CSS.escape(event.id)}"]`);
    li.dataset.status = event.status;
    li.lastChild.textContent = { working: 'Working', done: capital(PAST[job.action]), failed: 'Failed' }[event.status];
    if (event.status === 'working') {
      status.textContent = `${run.results.size + 1} of ${jobs.length}: ${job.repo.fullName}`;
      li.scrollIntoView({ block: 'nearest' });
      return;
    }
    run.results.set(event.id, event);
    li.querySelector('.state').replaceChildren(icon(event.status === 'done' ? 'check' : 'fail'));
    if (event.status === 'failed') li.querySelector('.flags').replaceChildren(el('b', {}, event.message));
    else apply(job);
  };

  let problem = null;
  try {
    await readLines(await api('/api/run', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm, items: jobs.map((j) => ({ id: j.repo.id, action: j.action })) }),
    }), onEvent);
    if (!run.halted && !run.stopped && run.results.size < jobs.length) problem = 'Repo Cleanup stopped before it finished.';
  } catch (err) {
    problem = err.message;
  }

  const lost = [...$('review').querySelectorAll('li[data-status="working"]')].map((li) => li.dataset.id);
  const result = (job) => {
    const event = run.results.get(job.repo.id);
    const base = { repo: job.repo, action: job.action };
    if (event) return { ...base, status: event.status, code: event.code, message: event.message };
    return lost.includes(job.repo.id) ? { ...base, status: 'unknown', message: 'The connection dropped during this one. Check the list to see how it ended.' } : { ...base, status: 'skipped' };
  };
  state.last = { items: jobs.map(result), problem: problem ?? run.halted, owner: state.owner, left: state.repos.length };
  state.stale = Boolean(problem) || state.last.items.some((i) => ['changed', 'gone'].includes(i.code) || i.status === 'unknown');
  save();
  $('rail').inert = false;
  renderViews();
  showResults();
}

function apply({ repo, action }) {
  state.marks.delete(repo.id);
  if (action === 'delete') state.repos = state.repos.filter((r) => r.id !== repo.id);
  else {
    const current = state.repos.find((r) => r.id === repo.id);
    if (current) current.archived = action === 'archive';
  }
  save();
}

// Results

/** Results of the last run. */
function showResults() {
  const { items, problem, owner, left } = state.last;
  const by = (status, action) => items.filter((i) => i.status === status && (!action || i.action === action));
  const failed = [...by('failed'), ...by('unknown')];
  const skipped = by('skipped');
  const deleted = by('done', 'delete');
  const counts = ORDER.map((a) => [by('done', a).length, PAST[a]]).concat([[failed.length, 'failed']]).filter(([n]) => n);
  const ownOnly = items.every((i) => i.repo.fullName.split('/')[0].toLowerCase() === owner.toLowerCase());

  const item = (i) => {
    const side = { done: capital(PAST[i.action]), failed: 'Failed', unknown: 'Check', skipped: 'Not started' }[i.status];
    const li = reviewItem(i, el('span', { class: 'muted' }, side), i.message ? el('b', {}, i.message) : i.status === 'skipped' ? `Still marked to ${i.action}.` : '');
    li.dataset.status = i.status === 'unknown' ? 'failed' : i.status === 'skipped' ? 'waiting' : i.status;
    if (i.status !== 'skipped') li.querySelector('.state').replaceChildren(icon(i.status === 'done' ? 'check' : 'fail'));
    return li;
  };
  const copy = el('button', { type: 'button', class: 'small', onclick: () => copyText(copy, deleted.map((i) => i.repo.fullName).join('\n')) }, 'Copy names');
  const again = failed.length + skipped.length;

  $('review').replaceChildren(
    el('header', { class: 'review-head' },
      el('h2', { tabIndex: -1 }, counts.length ? capital(counts.map(([n, word]) => `${n} ${word}`).join(', ')) : 'Nothing changed'),
      el('p', { role: 'status' }, [
        problem,
        again > 0 && `${plural(again, 'repo')} did not change and ${again === 1 ? 'is' : 'are'} still marked, so you can try again.`,
        !again && deleted.length > 0 && ownOnly && `All done. ${owner} now has ${plural(left, 'repo')}.`,
        !again && !(deleted.length > 0 && ownOnly) && 'All done.',
      ].filter(Boolean).join(' '))),
    el('div', { class: 'sheet', tabIndex: 0, role: 'region', 'aria-label': 'Results' },
      group('neutral', `${plural(failed.length, 'repo')} failed`, failed, { item }),
      group('neutral', `${plural(skipped.length, 'repo')} not started`, skipped, { item }),
      group('delete', `${plural(deleted.length, 'repo')} deleted`, deleted, { item, extra: copy, about: 'Keep the names if you might want one back. GitHub can restore some of them for 90 days, under Settings, Repositories, Deleted repositories.' }),
      group('archive', `${plural(by('done', 'archive').length, 'repo')} archived`, by('done', 'archive'), { item }),
      group('unarchive', `${plural(by('done', 'unarchive').length, 'repo')} unarchived`, by('done', 'unarchive'), { item }),
      deleted.length > 0 && state.session?.canDelete === true && revoke()),
    el('div', { class: 'confirm' }, el('button', { type: 'button', class: 'primary', onclick: backToList }, state.stale ? 'Refresh the list' : 'Back to the list')));
  show('results');
  $('review').querySelector('h2').focus();
}

function revoke() {
  const box = el('section', { class: 'permission' },
    el('h3', {}, 'Finished deleting?'),
    el('p', {}, 'GitHub CLI on this computer can still delete repos, even after you close Repo Cleanup. You can take that permission away now and allow it again another time.'),
    connectSteps('revoke', 'Take the permission away', async () => {
      state.session = await (await api('/api/session')).json();
      if (state.session.canDelete !== false) throw new Error('GitHub still lists the permission.');
      box.replaceChildren(el('h3', { tabIndex: -1 }, 'Permission taken away'), el('p', {}, 'GitHub CLI on this computer can no longer delete repos.'));
      box.firstChild.focus();
    }));
  return box;
}

function renderLastButton() {
  $('last').hidden = !state.last;
  $('last').setAttribute('aria-expanded', String(state.screen === 'results'));
}

$('last').addEventListener('click', showResults);

window.addEventListener('beforeunload', (e) => { if (state.screen === 'run') e.preventDefault(); });

// Loading

function showError(err, focus) {
  const retry = el('button', { type: 'button', class: 'secondary', onclick: () => start({ focus: true }) }, 'Try again');
  const more = el('button', { type: 'button', class: 'link', onclick: openHelp }, 'Fix common problems');
  const help = {
    gh_missing: ['Install GitHub CLI', 'Repo Cleanup helps you archive or delete old GitHub repos in bulk. It works through GitHub CLI, a free tool from GitHub that you install once.', installSteps()],
    gh_old: ['Update GitHub CLI', 'Repo Cleanup needs a newer version than the one on this computer.', installSteps()],
    logged_out: ['Connect your GitHub account', 'Repo Cleanup helps you archive or delete old GitHub repos in bulk. You sign in on github.com itself, so it never sees your password. You stay connected through GitHub CLI after you quit.', connectSteps('login', 'Connect to GitHub', async () => {
      await (await api('/api/session')).json();
      await start({ focus: true });
    })],
    server_down: ['Repo Cleanup is not running', 'Its terminal window was closed. Start Repo Cleanup again, then use the page it opens.'],
    stale_page: ['Reload this page', 'Repo Cleanup was restarted since this page opened.'],
    offline: ['Could not reach GitHub', 'Check your connection, then try again.'],
  }[err.code] ?? ['Could not load your repos', err.message];
  $('shown').textContent = '';
  const reload = ['server_down', 'stale_page'].includes(err.code);
  showMessage(...help, reload ? el('button', { type: 'button', class: 'secondary', onclick: () => location.reload() }, 'Reload page') : err.code !== 'logged_out' && retry, more);
  $('list').classList.add('blocked');
  document.body.classList.add('setup');
  if (focus) focusList();
}

function installSteps() {
  const os = /Win/.test(navigator.platform) ? 'windows' : /Mac/.test(navigator.platform) ? 'mac' : 'linux';
  const link = (href, text) => el('a', { href, target: '_blank', rel: 'noreferrer' }, text);
  if (os === 'linux') return el('ol', { class: 'steps' }, el('li', {}, 'Follow ', link('https://github.com/cli/cli#installation', 'GitHub’s install steps for Linux'), '.'), el('li', {}, 'Come back here and press Try again.'));
  return el('ol', { class: 'steps' },
    el('li', {}, 'Open the ', link('https://github.com/cli/cli/releases/latest', 'GitHub CLI download page'), ' and scroll to Assets.'),
    el('li', {}, 'Download the file ending in ', el('b', {}, os === 'mac' ? 'macOS_universal.pkg' : 'windows_amd64.msi'), '.'),
    el('li', {}, 'Open the file and follow the installer.'),
    el('li', {}, 'Come back here and press Try again.'));
}

function showLoading() {
  document.body.classList.remove('setup');
  $('about').replaceChildren();
  state.repos = [];
  state.history = [];
  state.shown = [];
  state.loaded = false;
  renderViews();
  showMessage(null);
  $('shown').textContent = `Loading repos${state.owner ? ` for ${state.owner}` : ''}`;
  $('rows').replaceChildren(...Array.from({ length: 14 }, (_, i) => el('tr', { class: 'skeleton', 'aria-hidden': 'true' },
    COLUMNS.map((c, j) => {
      const block = el('span');
      block.style.width = `${[56, 35 + ((i * 17) % 40), 50, 30 + ((i * 11) % 45), 0, 60][j]}%`;
      return el('td', { class: c.class }, block);
    }))));
  for (const b of $('mark-all').children) b.disabled = true;
  renderPiles();
}

async function loadRepos(focus) {
  const loadId = ++state.loadId;
  showLoading();
  try {
    const { repos } = await (await api(`/api/repos?owner=${encodeURIComponent(state.owner)}`)).json();
    if (loadId !== state.loadId) return; // a newer load replaced this one
    state.repos = repos;
    state.loaded = true;
    state.stale = false;
    // Point marks at fresh data, and drop marks for repos that are gone.
    const fresh = new Map(repos.map((r) => [r.id, r]));
    for (const [id, m] of state.marks) {
      if (m.repo.fullName.split('/')[0].toLowerCase() !== state.owner.toLowerCase()) continue;
      const repo = fresh.get(id);
      const stale = !repo || (m.action === 'archive' && repo.archived) || (m.action === 'unarchive' && !repo.archived);
      if (stale) state.marks.delete(id);
      else m.repo = repo;
    }
    renderViews();
    renderRows();
    if (focus) focusList();
  } catch (err) {
    if (loadId === state.loadId) showError(err, focus);
  }
}

async function start({ focus = false } = {}) {
  const loadId = ++state.loadId;
  showLoading();
  try {
    state.session = await (await api('/api/session')).json();
    if (loadId !== state.loadId) return;
    const { owners, login } = state.session;
    if (!owners.includes(state.owner)) state.owner = login;
    $('owner').replaceChildren(...owners.map((o) => el('option', { value: o, selected: o === state.owner }, o)));
    $('owner-field').hidden = false;
    $('demo').hidden = !state.session.demo;
    const known = owners.map((o) => o.toLowerCase());
    for (const [id, m] of state.marks) if (!known.includes(m.repo.fullName.split('/')[0].toLowerCase())) state.marks.delete(id);
    await loadRepos(focus);
  } catch (err) {
    if (loadId === state.loadId) showError(err, focus);
  }
}

restore();
renderHead();
renderViews();
renderLastButton();
start();

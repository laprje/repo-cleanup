// Everything that talks to the gh CLI. Commands run through execFile with an
// argument array, so repo names never pass through a shell.
import { execFile, spawn } from 'node:child_process';
import { delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEMO = process.argv.includes('--demo');
const GH = DEMO ? fileURLToPath(new URL('./test/fake-gh.mjs', import.meta.url)) : process.env.GH_BIN || 'gh';
// Windows cannot execute a script by its shebang, so the fake gh runs through node.
const [COMMAND, PREFIX] = GH.endsWith('.mjs') ? [process.execPath, [GH]] : [GH, []];
const ENV = { ...process.env, GH_HOST: 'github.com', GH_PROMPT_DISABLED: '1', NO_COLOR: '1', GH_NO_UPDATE_NOTIFIER: '1' };
// gh installed after startup is not on PATH yet, so add the usual install folders.
const PATH_KEY = Object.keys(ENV).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
ENV[PATH_KEY] = [ENV[PATH_KEY], ...(process.platform === 'win32' ? ['C:\\Program Files\\GitHub CLI'] : ['/opt/homebrew/bin', '/usr/local/bin'])].filter(Boolean).join(delimiter);

export class GhError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const FORKS = 'Other people have forks of this private repo, and they would be deleted with it. Archive it instead, or delete it on GitHub.';

function classify(err, stderr) {
  if (err.code === 'ENOENT') return new GhError('gh_missing', 'GitHub CLI is not installed on this computer.');
  const text = stderr.trim();
  if (/unknown flag/i.test(text)) return new GhError('gh_old', 'GitHub CLI is too old. Update it to 2.48 or newer, then try again.');
  if (/environment variable is being used/i.test(text)) return new GhError('env_token', 'This computer sets a GH_TOKEN or GITHUB_TOKEN variable, and GitHub CLI uses that instead of your login. Remove it, then start Repo Cleanup again.');
  if (/SAML|single sign-on/i.test(text)) return new GhError('sso', 'This organization uses single sign-on, and has not approved GitHub CLI yet.');
  if (/gh auth login|not logged in|HTTP 401|Bad credentials/i.test(text)) return new GhError('logged_out', 'You are not connected to GitHub.');
  if (/delete_repo/i.test(text)) return new GhError('scope', 'GitHub has not allowed deleting yet. Review these repos again to allow it.');
  if (/cascading|delet\w+ .*forks/i.test(text)) return new GhError('forks', FORKS);
  if (/HTTP 404/i.test(text)) return new GhError('gone', 'GitHub cannot find this repo. It may already be deleted.');
  if (/rate limit/i.test(text)) return new GhError('rate_limit', 'GitHub is asking us to slow down. Wait a few minutes and try again.');
  if (/error connecting|could not resolve|dial tcp|timeout|network is unreachable/i.test(text) || err.killed) return new GhError('offline', 'Could not reach GitHub. Check your connection.');
  return new GhError('gh_failed', text.split('\n')[0] || err.message);
}

function gh(args, { timeout = 60_000, keepPartial = false } = {}) {
  return new Promise((resolve, reject) => {
    execFile(COMMAND, [...PREFIX, ...args], { env: ENV, timeout, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout);
      // GraphQL can return useful data next to an error, for example one org that requires SSO.
      if (keepPartial && stdout.trim().startsWith('[')) return resolve(stdout);
      reject(classify(err, stderr));
    });
  });
}

const CONNECT = {
  login: ['auth', 'login', '--hostname', 'github.com', '--web', '--skip-ssh-key'],
  delete: ['auth', 'refresh', '-h', 'github.com', '-s', 'delete_repo'],
  revoke: ['auth', 'refresh', '-h', 'github.com', '-r', 'delete_repo'],
};

/** Logs in, or adds or removes delete_repo, with GitHub's one-time code. gh prints the code, then waits for approval. */
export function connect(kind, { onCode, signal }) {
  return new Promise((resolve, reject) => {
    if (!Object.hasOwn(CONNECT, kind)) return reject(new GhError('bad_request', 'Unknown permission.'));
    const child = spawn(COMMAND, [...PREFIX, ...CONNECT[kind]], { env: ENV, signal, stdio: ['ignore', 'ignore', 'pipe'] });
    let text = '';
    let code;
    child.stderr.setEncoding('utf8').on('data', (chunk) => {
      text += chunk;
      if (!code && (code = text.match(/\b[A-Z\d]{4}-[A-Z\d]{4}\b/)?.[0])) onCode(code);
    });
    child.on('error', (err) => reject(err.name === 'AbortError' ? err : classify(err, text)));
    child.on('close', (status) => {
      if (status === 0) return resolve();
      if (/expired/i.test(text)) return reject(new GhError('expired', 'That code ran out before it was approved.'));
      if (/access_denied|denied/i.test(text)) return reject(new GhError('denied', 'The request was cancelled on GitHub.'));
      if (/received credentials for/i.test(text)) return reject(new GhError('wrong_account', 'Your browser is signed in to a different GitHub account. Switch accounts on github.com first.'));
      // gh prints the reason last.
      reject(classify({ message: 'GitHub CLI stopped before it finished.' }, code ? text.trim().split('\n').at(-1) : text));
    });
  });
}

/** Who is logged in, and whether the token may delete. canDelete is null when the token does not list scopes. */
export async function getSession() {
  const raw = await gh(['api', '-i', 'user']);
  const split = raw.search(/\r?\n\r?\n/);
  const head = raw.slice(0, split);
  const user = JSON.parse(raw.slice(split));
  const scopes = head.match(/^x-oauth-scopes:[ \t]*(.*?)\r?$/im)?.[1];
  return {
    login: user.login,
    canDelete: scopes ? scopes.split(/,\s*/).includes('delete_repo') : null,
  };
}

const ORGS = `query($endCursor:String){viewer{organizations(first:100,after:$endCursor){
  pageInfo{hasNextPage endCursor} nodes{login}}}}`;

export async function getOrgs() {
  const pages = JSON.parse(await gh(['api', 'graphql', '--paginate', '--slurp', '-f', `query=${ORGS}`], { keepPartial: true }));
  return pages.flatMap((p) => p.data?.viewer?.organizations?.nodes ?? []).filter(Boolean).map((o) => o.login);
}

const REPOS = `query($owner:String!,$endCursor:String){repositoryOwner(login:$owner){
  repositories(first:50,after:$endCursor,ownerAffiliations:[OWNER]){
    pageInfo{hasNextPage endCursor}
    nodes{id name nameWithOwner url description visibility isFork isArchived isEmpty diskUsage
      stargazerCount forkCount createdAt pushedAt viewerCanAdminister
      primaryLanguage{name} parent{nameWithOwner}
      defaultBranchRef{target{... on Commit{committedDate}}}}}}}`;

const MINUTE = 60_000;

export function toRepo(n) {
  const created = Date.parse(n.createdAt);
  const pushed = n.pushedAt ? Date.parse(n.pushedAt) : created;
  return {
    id: n.id,
    name: n.name,
    fullName: n.nameWithOwner,
    url: n.url,
    description: n.description || '',
    visibility: n.visibility.toLowerCase(),
    fork: n.isFork,
    parent: n.parent?.nameWithOwner ?? null,
    // A fork whose last push predates the fork itself only holds upstream's work.
    untouchedFork: n.isFork && pushed <= created + MINUTE,
    archived: n.isArchived,
    empty: n.isEmpty,
    sizeKb: n.diskUsage ?? 0,
    stars: n.stargazerCount,
    forks: n.forkCount,
    language: n.primaryLanguage?.name ?? null,
    created,
    pushed,
    committed: n.defaultBranchRef?.target?.committedDate ? Date.parse(n.defaultBranchRef.target.committedDate) : null,
    admin: n.viewerCanAdminister,
  };
}

export async function getRepos(owner) {
  const pages = JSON.parse(await gh(['api', 'graphql', '--paginate', '--slurp', '-f', `owner=${owner}`, '-f', `query=${REPOS}`], { timeout: 180_000, keepPartial: true }));
  const lists = pages.map((p) => p.data?.repositoryOwner?.repositories);
  if (!lists.length || lists.some((l) => !l)) {
    throw new GhError('gh_failed', pages.find((p) => p.errors)?.errors[0].message ?? `GitHub returned no repos for ${owner}.`);
  }
  return lists.flatMap((l) => l.nodes).filter(Boolean).map(toRepo);
}

const VERBS = { archive: 'archive', unarchive: 'unarchive', delete: 'delete' };

/** Runs one action. Confirms first that the name still points at the repo the user reviewed. */
export async function act(action, repo) {
  const verb = VERBS[action];
  if (!verb) throw new GhError('bad_request', `Unknown action: ${action}`);
  // GitHub redirects renamed repos, so a stale name could otherwise hit a different repo.
  const now = JSON.parse(await gh(['api', `repos/${repo.fullName}`, '--jq', '{id: .node_id, name: .full_name, private: .private, forks: .forks_count}']));
  if (now.id !== repo.id || now.name.toLowerCase() !== repo.fullName.toLowerCase()) {
    throw new GhError('changed', 'This repo was renamed or replaced since the list loaded. Refresh the list before you try again.');
  }
  // gh before 2.104 deletes a private repo's forks without saying so.
  if (action === 'delete' && now.private && now.forks > 0) throw new GhError('forks', FORKS);
  await gh(['repo', verb, repo.fullName, '--yes']);
}

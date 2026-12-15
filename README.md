# Repo Cleanup

Archive or delete many old GitHub repos at once, from a page that runs on your own computer.

![Repo Cleanup showing a list of old repos, some marked to archive and some to delete](docs/screenshot.png)

Repo Cleanup works through [GitHub CLI](https://cli.github.com) (`gh`), a free tool from GitHub. You don't create a token or give a third-party site access to your account.

**New to the terminal?** Follow [Getting started](docs/getting-started.md). If something goes wrong, see [Troubleshooting](docs/troubleshooting.md).

## Try it without touching your account

```sh
npx github:laprje/repo-cleanup --demo
```

The demo uses invented repos and never contacts GitHub.

## Start

You need:

- [Node.js](https://nodejs.org) 20 or newer
- [GitHub CLI](https://cli.github.com) 2.48 or newer. If you aren't logged in, Repo Cleanup walks you through it.

```sh
npx github:laprje/repo-cleanup
```

Or keep a copy:

```sh
git clone https://github.com/laprje/repo-cleanup.git
cd repo-cleanup
npm start
```

It opens in your browser. Press Ctrl+C in the terminal to quit. In the cloned folder you can also double-click `Repo Cleanup.command` on a Mac or `Repo Cleanup.cmd` on Windows.

## Allow deleting

Archiving works straight away. The first time you review a deletion, Repo Cleanup asks you to press **Allow deleting** and approve a one-time code on GitHub. You can also do it in a terminal:

```sh
gh auth refresh -h github.com -s delete_repo
```

The permission stays with GitHub CLI after you quit. To take it away, use **Finished deleting?** at the end of the results, or run:

```sh
gh auth refresh -h github.com -r delete_repo
```

## Use it

1. Pick your account or one of your organizations.
2. Narrow the list with a view, a search, or **No changes for**.
3. Mark repos: blue to archive, red to delete, green to unarchive.
4. Press **Review** and check the list. Nothing changes before this step.
5. If you are deleting, scroll through the whole list, then type the count, such as `delete 12`.
6. Afterwards, **Last results** keeps the names of deleted repos and the reason for anything that failed, until you close the tab.

To mark several at once, shift-click a second sticker to include everything between, or use **Mark all to archive** and **Mark all to delete**, which apply to the repos shown. **Undo** steps back one change at a time, and your marks survive a page reload.

| Key | Action |
| --- | --- |
| `↑` `↓` | Move |
| `A` | Archive |
| `D` | Delete |
| `K` | Keep |
| `U` | Undo |
| `R` | Review |
| `/` | Search |
| `Esc` | Go back |

**No changes for** counts from the last push, or from the day the repo was created or forked if that is later. If the main branch is much older than the last push, for example because a bot pushed to another branch, the row shows both.

**Unchanged fork** means nothing was pushed since you forked it. **How it works**, at the bottom left, explains the other words.

## Before you delete

Treat deleting as permanent. GitHub can restore some repos for 90 days (Settings, Repositories, Deleted repositories), but [not all of them](https://docs.github.com/en/repositories/creating-and-managing-repositories/restoring-a-deleted-repository), and forks often can't be restored. If you are unsure, archive instead.

Repo Cleanup has these checks:

- Every repo to delete must have been on screen before you can confirm, and repos with stars, forks or recent changes are listed first.
- You must type the exact number of repos being deleted.
- Before each change, it confirms the name still points at the repo you reviewed.
- It refuses to delete a private repo that has forks, because GitHub would delete the forks too.
- It works on one repo at a time. **Stop** ends the run after the current one.

## Privacy and security

The server listens on `127.0.0.1` only, so other computers can't reach it. It rejects requests from other websites. It sends no analytics, and the only service it contacts is GitHub, through `gh`.

## Limits

- It works with github.com only, not GitHub Enterprise Server.
- It lists repos owned by the account `gh` is using. To switch accounts, run `gh auth switch` and refresh the list.
- You can only change repos where you are an admin.

## Settings

| Environment variable | Effect |
| --- | --- |
| `PORT` | Port to use. The default is 4790, or any free port if that is taken. |
| `NO_OPEN=1` | Don't open the browser. |
| `GH_BIN` | Path to `gh`, if it is not on your `PATH`. |

## Development

There are no npm dependencies and no build step.

```sh
npm run demo   # invented repos
npm test       # runs against a fake gh, never contacts GitHub
```

`server.mjs` is the local server, `gh.mjs` makes every `gh` call, and `public/` is the page.

## License

[MIT](LICENSE). The Familjen Grotesk font in `public/fonts` is under the [SIL Open Font License](public/fonts/OFL.txt).

Repo Cleanup is not affiliated with GitHub.

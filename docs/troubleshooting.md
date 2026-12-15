# Troubleshooting

Find the message or problem you have.

- [Starting](#starting)
- [Connecting to GitHub](#connecting-to-github)
- [The list](#the-list)
- [Archiving and deleting](#archiving-and-deleting)
- [Still stuck](#still-stuck)

Some fixes ask you to run a command. [Getting started](getting-started.md#2-open-a-terminal) explains how to open a terminal.

## Starting

### "command not found: npx", or "'npx' is not recognized"

Node.js is not installed, or the terminal was open before you installed it. Install it from [nodejs.org](https://nodejs.org), then open a new terminal window.

### Windows says "running scripts is disabled on this system"

You are in PowerShell. Use **Command Prompt** from the Start menu instead.

### Mac says it can't verify `Repo Cleanup.command`

macOS blocks launchers downloaded from the internet. The easiest way round it is the one-line command in [Getting started](getting-started.md#4-start-it-for-real).

To use the downloaded launcher anyway, try to open it once, then open **System Settings**, **Privacy & Security**, scroll down, and press **Open Anyway**. Only do this for a copy you downloaded from this repo.

### The browser didn't open

Look in the terminal for an address that starts with `http://127.0.0.1` and paste it into your browser.

### "Repo Cleanup is not running"

Its terminal window was closed. Start Repo Cleanup again and use the page it opens. Anything already archived or deleted stays that way. Stickers in another account may be gone, so check them before you review.

### "Install GitHub CLI" still shows after installing it

Press **Try again**. If that doesn't help, quit Repo Cleanup, open a new terminal window, and start it again.

## Connecting to GitHub

### The code doesn't work

Codes run out after about 15 minutes. Press **Cancel**, then get a new one.

### GitHub connected the wrong account

Your browser was signed in to a different account. Sign out on github.com, then run this and connect again in Repo Cleanup:

```sh
gh auth logout -h github.com
```

### "This computer sets a GH_TOKEN or GITHUB_TOKEN variable"

Another tool has set a GitHub password for the whole computer, and GitHub CLI uses it instead of your login. Remove it from the terminal you start Repo Cleanup in.

```sh
unset GH_TOKEN GITHUB_TOKEN
```

In Windows Command Prompt, run `set GH_TOKEN=` and `set GITHUB_TOKEN=` instead. Then start Repo Cleanup from that same window.

### "This organization uses single sign-on"

Run this. When GitHub asks you to approve GitHub CLI, also press **Authorize** next to the organization's name.

```sh
gh auth refresh -h github.com
```

### The buttons in Repo Cleanup don't work

Open **Use a terminal instead** under the button, run the command it shows, and answer its questions. Then press **I ran it, check again**.

### I want to disconnect my account

Repo Cleanup uses the login that GitHub CLI keeps on your computer, and it stays after you quit. This removes it:

```sh
gh auth logout -h github.com
```

## The list

### A repo is missing

- Check the account menu at the top left. Repos in an organization are listed under its name.
- Choose **All repos**, clear the search, and set **No changes for** to **Any time**.
- Press **Refresh list**.
- Repos that other people own are never listed, even if you can edit them.

### An organization is missing from the menu

The organization may not allow GitHub CLI. One of its owners can approve it on GitHub. See [GitHub's guide](https://docs.github.com/en/organizations/managing-oauth-access-to-your-organizations-data).

### A repo says "View only"

Only an admin of the repo can archive or delete it. Ask one to do it, or to make you an admin.

### The date looks wrong

**No changes for** counts every branch. A bot or an old side branch can make a repo look recently used. When the main branch is much older, its age is shown too.

## Archiving and deleting

### I archived something by mistake

Choose **Archived** on the left, give the repo a green sticker, then review and confirm.

### I deleted something by mistake

Act soon. On github.com, open **Settings**, **Repositories**, **Deleted repositories**, and look for **Restore**. GitHub can restore many repos for 90 days, but often not forks. See [GitHub's guide](https://docs.github.com/en/repositories/creating-and-managing-repositories/restoring-a-deleted-repository).

If it isn't there, a copy on your own computer still has the files and their history.

### "Cannot be deleted here"

Deleting a private repo also deletes other people's forks of it, so Repo Cleanup refuses. Archive it, or delete it on github.com if you are sure.

### "This repo was renamed or replaced since the list loaded"

Press **Refresh list** and mark it again. Repo Cleanup stops here so it can't delete the wrong repo.

### "GitHub is asking us to slow down"

Wait a few minutes, then review the repos that are left. They keep their stickers.

### The delete box doesn't appear

Press **Show more** until you reach the end of the list. Every repo to delete has to be on screen once first.

### Some repos failed

The reason is next to each one, and **Last results** at the bottom left brings the page back until you close the tab. Repos that failed keep their stickers, so you can fix the cause and review again.

### I want to take the delete permission away

After a deletion, open **Last results** and use **Finished deleting?** at the end. Or run:

```sh
gh auth refresh -h github.com -r delete_repo
```

## Still stuck

[Open an issue](https://github.com/laprje/repo-cleanup/issues/new). Say what you did, what you saw, and whether you use Mac, Windows or Linux. Issues are public, so leave out passwords, tokens and the names of private repos.

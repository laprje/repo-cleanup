# Getting started

This guide is for people who don't usually use a terminal. Set aside about ten minutes the first time.

## 1. Install two free tools

| Tool | What to do |
| --- | --- |
| **Node.js** runs Repo Cleanup | Go to [nodejs.org](https://nodejs.org), download the version marked LTS, open the file and follow the installer. |
| **GitHub CLI** talks to GitHub | Go to the [download page](https://github.com/cli/cli/releases/latest) and scroll to Assets. On a Mac, download the file ending in `macOS_universal.pkg`. On Windows, download the one ending in `windows_amd64.msi`. Open it and follow the installer. |

On Linux, use [GitHub's install steps](https://github.com/cli/cli#installation).

## 2. Open a terminal

A terminal is a window where you type commands. You need it once each time you start Repo Cleanup.

- **Mac:** press Command and Space, type `Terminal`, then press Return.
- **Windows:** open the Start menu, type `Command Prompt`, then press Enter.

If the terminal was already open when you installed the tools, close it and open a new one.

## 3. Practise with the demo

Copy this line, paste it into the terminal, and press Return:

```sh
npx --yes https://github.com/laprje/repo-cleanup/archive/refs/heads/master.tar.gz --demo
```

Repo Cleanup opens in your browser with invented repos. Mark some, review them and delete them. Nothing real changes.

To stop the demo, click the terminal window and press Control and C together.

## 4. Start it for real

Paste the same line without `--demo`:

```sh
npx --yes https://github.com/laprje/repo-cleanup/archive/refs/heads/master.tar.gz
```

Keep the terminal window open while you use Repo Cleanup.

## 5. Connect your account

If Repo Cleanup asks you to connect:

1. Press **Connect to GitHub**. You get a one-time code.
2. Press **Copy code and open GitHub**. Sign in if GitHub asks, then paste the code.
3. Approve **GitHub CLI**, then go back to the Repo Cleanup page. Your repos load by themselves.

Only enter a code that Repo Cleanup is showing you at that moment.

## 6. Clean up

1. Choose **Unchanged forks** on the left. These are copies of other people's repos that you never changed, so they are a good place to start.
2. Give a repo a blue sticker to archive it or a red one to delete it.
3. Press **Review** and read the list. If it is long, press **Show more** until you reach the end.
4. Confirm. To delete, type the words it shows, such as `delete 3`.

**Not sure? Archive it.** An archived repo stays on GitHub but can't be changed, and you can undo it. Deleting is often permanent.

The first time you delete, GitHub asks for one more approval. Press **Allow deleting** and follow the same steps as in part 5.

## 7. Finish

If you deleted repos, the results page offers to take the delete permission away again. It's a good habit, because GitHub CLI keeps the permission after you quit.

Then close the browser tab and the terminal window.

If something doesn't work, see [Troubleshooting](troubleshooting.md).

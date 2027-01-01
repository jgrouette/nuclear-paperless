# Nuclear Paperless: notes for Claude

Personal planner app, hosted on GitHub Pages from the `main` branch: https://jgrouette.github.io/nuclear-paperless/
Several Claude sessions (phone and PC) work on this repository, each on its own branch. Only `main` is live.

## Finishing a change: always publish it to `main`

The owner expects every finished change to be live without having to ask. When a change is done and checked:

1. `git fetch origin main` and merge it into your branch (`git merge origin/main`). Other sessions push to `main` often.
2. Resolve conflicts. The usual one is the version number (below): keep the other side's changes, then take the next number.
3. Bump the version to one more than the highest on `main`. All three must match:
   - `index.html`: `const APP_BUILD = 'nuclear-paperless-vN';`
   - `index.html`: the Settings footer `(update N)`
   - `sw.js`: `const CACHE = 'nuclear-paperless-vN';`
   Installed apps reload only when this number changes, so a change without a bump never reaches devices.
4. Check the app script still parses (extract the `<script>` blocks from `index.html` and run `node --check`), and test the change in Chromium with Playwright where it's practical.
5. Commit, push your branch, then push to `main` (`git push origin HEAD:main`). If `main` moved in the meantime, go back to step 1. Never force-push `main`.
6. Tell the owner the update number so they can check it under Settings.

## Things that do not deploy from `main`

- `inbox-worker/worker.js` runs on Cloudflare. After changing it, tell the owner to paste the new code into the worker (Edit code › Deploy), as in `SETUP.md`.
- `claude-desktop/` is installed on the owner's PC; say when it needs reinstalling.
- Claude's tools live in `inbox-worker/worker.js`. In scrambled mode they run on the owner's PC instead, so after changing them also run `node claude-desktop/scrambled/build.js`, and the owner has to reinstall `nuclear-paperless-scrambled.mcpb`.

## Scrambled mode

- Everything sent to the inbox goes through `nfetch()` in `index.html`, which scrambles it when the mode is on. Never call the inbox with plain `fetch()`.

## Conventions

- The owner's lists, photos and secrets never go in this repository. They live on devices, OneDrive and Cloudflare secrets.
- Commit messages and in-app text are plain language for a non-programmer.
- Keep `README.md` and `SETUP.md` in step with user-visible changes.

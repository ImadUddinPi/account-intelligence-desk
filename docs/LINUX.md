# Running on Linux

The system was built on Windows with Edge. Since 2027-01-01 the same code runs on Linux too: everything that depends on the computer goes through `src/machine.js`, and nothing about the browser is assumed any more.

## What it needs

- Node 22.5 or newer (`node:sqlite`). It was built on Node 24.
- A Chromium-based browser for LinkedIn: Chrome, Edge, Chromium, Brave, Vivaldi. The system drives it over the Chrome DevTools Protocol. Firefox does not speak it.
- The time zone of the owner. Working hours, quiet windows, the timetable and the day's limits are local time.
- `ps` and `git` as every distribution has them. `notify-send` (package `libnotify-bin` on Debian and Ubuntu) for notices on the screen, if wanted.

## What is assigned where

All four files are in `data/`, belong to one computer, and are not in the repository.

| File | Says | When it is missing or empty |
|---|---|---|
| `logins.json` | which browser each LinkedIn login works in | the login stands at "No browser" and nothing on LinkedIn happens. Everything else works |
| `machine.json` | `reader`: the headless browser for public websites. `notices`: `false` for none on the screen | no websites are read; companies stay due |
| `ai.json` | `bin` and `configDir`: where Claude Code is and whose sign-in it uses | `~/.local/bin/claude`, else `claude` from the path, with its usual sign-in |
| `email-project.json` | `dir`: the folder of the cold-email project | its lists are not read again; what was read before stays |

### The browser of a login

```json
{ "id": "L1", "label": "...", "browser": { "attach": "launch", "program": "/path/to/browser", "userDataDir": "~/.linkedin-desk/L1" } }
```

- `"attach": "launch"`: the system starts this browser itself, with a data folder that belongs to it, and connects without asking. The owner signs in to LinkedIn there once. Always let the system open it; opened by hand without the connection it cannot be reached, and the card says so.
- `"attach": "switch"`: the browser the owner uses anyway. `userDataDir` is its normal folder (for example `~/.config/google-chrome`) and `profileDirectory` the profile (`Default`). In `chrome://inspect/#remote-debugging` or `edge://inspect/#remote-debugging`, "Allow remote debugging for this browser instance" has to be on, and each new connection asks for **Allow**. Chrome since version 136 ignores `--remote-debugging-port` on its normal folder, so this switch is the only way in there.
- A browser already started with a fixed `--remote-debugging-port` may write no port file in its folder. Name the port in the first login's `browser`: `"cdpPorts": [9333]`. No Allow click is asked then.
- `program` is the browser itself, not a wrapper in a sandbox with its own process numbers (Flatpak): whether the browser is open is read from the link `SingletonLock` in its data folder, which names its process.
- `"attach": "lightpanda"` with `program`, `port` and `jar` (a file that holds that login's own session): see `docs/design/lightpanda.md`. Never put another browser's cookies in it. The server is restarted between jobs once it holds more than `maxMB` (1500).
- `args` adds start options, for example `["--password-store=basic"]` on a computer without a keyring. Decide that before the first sign-in: the saved sign-in can be read only the way it was written.
- One folder is never used by two browsers or two systems at once.

Write the file, and start the system again (`npm run stop`, `npm start`) when a login got its first browser.

### The reader of public websites

```json
{ "reader": { "program": "/path/to/chromium" } }
```

or `{ "reader": { "channel": "chrome" } }` for one that Playwright finds by itself (`chrome`, `msedge`). It runs headless, with a throw-away profile, signed in to nothing. It can be the same program as above. Never point it at a login's folder.

Or `{ "reader": { "lightpanda": "/usr/bin/lightpanda" } }`: Lightpanda is then started as a server on a free port for each run, and reads under its own name. It is for public websites only, never a LinkedIn login.

## What is different from Windows

| | Windows | Linux |
|---|---|---|
| Is a login's browser open? | the command lines of its processes | `SingletonLock` in its data folder |
| Whose lock file is it? | process number and start time | process number, start as the kernel counts it, and the boot |
| Notices | a balloon from PowerShell | `notify-send` |
| `npm run autostart:install` | a shortcut in the Startup folder | `~/.config/autostart/linkedin-desk.desktop`, started with the desktop session |
| `npm run dashboard` | opens the default browser | the same, with `xdg-open` |
| Lettering of the pages | Bahnschrift and Segoe UI | the system's own sans serif, unless these fonts are installed |

A computer without a desktop session: the browser needs a screen (a virtual one will do), and a systemd user unit has to start `scripts/start.js` instead of the autostart file (`Type=oneshot`, `RemainAfterExit=yes`, `ExecStop` with `scripts/stop.js`).

`scripts/retired/` and `scripts/autostart.ps1` are for Windows only.

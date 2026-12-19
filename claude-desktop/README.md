# Nuclear Paperless in Claude Desktop (private, this PC only)

A small local connector that lets Claude Desktop read and add to your Nuclear Paperless lists.
It is set up in Claude Desktop on your own Windows PC, not as an organization connector, so nobody else
in your Claude workspace can see or use it.

## Install (one command)

Open **PowerShell** (Start menu, type PowerShell) and paste:

```powershell
irm https://raw.githubusercontent.com/jgrouette/nuclear-paperless/main/claude-desktop/install.ps1 | iex
```

It asks for your inbox address once (Nuclear Paperless › Settings › Set inbox address…), tests everything,
and restarts Claude Desktop. No admin rights or extra software are needed: it uses Windows PowerShell,
which is part of Windows.

### Or: install as an extension (newer Claude apps)

In Claude: Settings › Desktop app › Extensions › Manage, then drag [`nuclear-paperless.mcpb`](nuclear-paperless.mcpb)
onto the page, click Install, and paste your inbox address (Claude stores it privately). Use either this or the
installer, not both.

## How it works

```
Claude Desktop ──stdio──> nuclear-paperless-mcp.ps1 (your PC) ──HTTPS──> your Cloudflare inbox worker <──> Nuclear Paperless app (phone/PC)
```

- **Reading** uses the private copy the app shares with your inbox whenever it is open and online
  (open activities from 60 days back to 30 days ahead, plus all standing lists).
- **Adding** drops the activity into your inbox; the app files it in the list you named as soon as it is open
  on any device (it checks every minute).
- **Removing** works only for activities Claude added (each has a `remove_id`), so Claude can undo its own
  mistakes or tests but can't delete anything else.
- Claude Desktop starts the connector itself each time it opens. Nothing else runs in the background.

## Security

- The inbox address contains your secret key. It is stored in `%USERPROFILE%\.nuclear-paperless\inbox.key`,
  encrypted with Windows DPAPI so only your Windows account on this PC can read it. It is never printed,
  logged, or written to `claude_desktop_config.json`.
- The installer backs up `claude_desktop_config.json` (next to it, `.backup-<date>`) and only adds the
  `nuclear-paperless` entry. Existing settings and connectors are kept, and it checks that before saving.

## Tools Claude gets

| Tool | What it does |
| --- | --- |
| `list_lists` | Your day lists, standing lists and project sections, with counts |
| `get_tasks` | A day or range of days, optionally one list (or a standing list such as Groceries) |
| `get_overdue_tasks` | Activities still open on earlier days (past Day Plan appointments aren't counted) |
| `search_tasks` | Search by words, list, date range, overdue, or source (Claude, Siri, a calendar) |
| `add_task` | Add to a list for a day, with optional time and details |
| `remove_task` | Take back something Claude added |

## Remove

```powershell
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/jgrouette/nuclear-paperless/main/claude-desktop/install.ps1))) -Uninstall
```

## Troubleshooting

- Claude Desktop's log for this connector: `%APPDATA%\Claude\logs\mcp-server-nuclear-paperless.log`.
- "did not recognise this computer's address (404)": the key changed. Run the installer again.
- Lists look out of date: open Nuclear Paperless once; replies say when the lists were last shared.

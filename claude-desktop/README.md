# Nuclear Paperless in Claude Desktop (private, this PC only)

A small local connector that lets Claude Desktop read and change your Nuclear Paperless lists: anything you can do in the app.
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

1. Download [`nuclear-paperless.mcpb`](nuclear-paperless.mcpb).
2. Double-click it in your Downloads folder. Claude opens it: click **Install** (or **Replace** when updating).
   The first time, paste your inbox address (Claude stores it privately).
3. Quit Claude Desktop fully (right-click its icon by the clock › Quit) and open it again.

To update later, do the same: double-click the new file, then Replace. Use either this or the installer, not both.

## How it works

```
Claude Desktop ──stdio──> nuclear-paperless-mcp.ps1 (your PC) ──HTTPS──> your Cloudflare inbox worker <──> Nuclear Paperless app (phone/PC)
```

- Claude works on the **shared copy** that your phone and PC sync with (version 2, update 67 and later), so every change
  shows on all your devices within about a minute while the app is open. Claude reads first, gets each activity's
  `#id`, then acts on it.
- **Deleting** only hides things; Claude can bring them back (`restore`). AnyList copies stay read-only.
- The tools themselves live in your Cloudflare inbox. When the inbox is updated with new abilities, the connector
  picks them up the next time Claude Desktop starts; no reinstall. With an older inbox it falls back to the
  version 1 tools (read, add, and remove what Claude added).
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
| `get_lists` | Overview: day sections, projects, Not Yet Filed, and every list by list section |
| `get_activities` | A day or range of days, one list/project/section, Not Yet Filed, overdue, or a word search (with `#ids`) |
| `get_habits` | How each habit is going: the week day by day, and the month |
| `mark_habits` | Mark habits done or missed for a day, or clear them |
| `add_activities` | Add one or more activities to a day section, project, list or Not Yet Filed |
| `update_activity` | Change an activity's title or details |
| `complete_activities` | Tick off (or untick) activities; linked copies tick together |
| `delete_activities` | Delete activities, or bring them back |
| `move_activities` | Move or copy activities anywhere, optionally to a position |
| `create_list`, `update_list`, `delete_list` | Make, rename, move between sections, reorder, delete or bring back lists |
| `manage_list_section` | Create, rename, reorder or delete list sections |
| `manage_project` | Create, rename, move to another day or delete projects |

## Remove

```powershell
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/jgrouette/nuclear-paperless/main/claude-desktop/install.ps1))) -Uninstall
```

## Troubleshooting

- Claude Desktop's log for this connector: `%APPDATA%\Claude\logs\mcp-server-nuclear-paperless.log`.
- "did not recognise this computer's address (404)": the key changed. Run the installer again.
- Lists look out of date: open Nuclear Paperless once; replies say when the lists were last shared.

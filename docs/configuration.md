# Configuration and storage

Every setting is optional. An environment variable wins over the config file,
which wins over the default, setting by setting.

## Look and change

```sh
term-mpc config                            # each setting in effect and where it came from (env, file, default)
term-mpc config init                       # write a commented template (never replaces a file)
term-mpc config set audio.latencyMs 40     # change one setting; a bad value is refused
term-mpc config set sampleDirs ~/Samples ~/Breaks
term-mpc config unset audio.latencyMs      # back to the default
```

The PROJECT menu's Storage page changes the folder settings from inside the
app. To move existing projects, see [moving the projects folder](projects.md#moving-the-projects-folder).

## The file

`$XDG_CONFIG_HOME/term-mpc/config.json`, else `~/.config/term-mpc/config.json`,
on macOS and Linux alike. It is JSON that may hold `//` and `/* */` comments
and trailing commas. A missing or `null` setting takes its default. Paths may
start with `~`; a relative path in the file is taken from the home folder, one
in a variable from the current folder.

```jsonc
{
  "projectsDir": "~/Music/term-mpc/projects",
  "sampleDirs": ["~/Music/term-mpc", "~/Samples/breaks"],
  "exportDir": "~/Music/term-mpc/exports",
  "audio": { "sink": "auto", "latencyMs": 30, "leadFrames": 1024, "input": "MacBook Pro Microphone" },
  "autoSave": true,
  "autoSaveSeconds": 1
}
```

Mistakes never stop the app and never cost you the file:

- An unknown key or a bad value gets one line on the status line (and in
  `term-mpc config`) and is ignored; the rest still applies.
- A file that is not valid JSON is reported the same way, and the defaults
  are used until it is fixed. Nothing in term-mpc writes over it until it
  parses.
- term-mpc writes the file through a temporary file and keeps your comments,
  your other settings and any keys it does not know.

## Settings

| Setting | Variable | Default on macOS | Default on Linux | What it is |
| --- | --- | --- | --- | --- |
| `projectsDir` | `TERM_MPC_PROJECTS_DIR` | `~/Library/Application Support/term-mpc/projects` | `$XDG_DATA_HOME/term-mpc-data/projects` (`~/.local/share/term-mpc-data/projects`) | where projects are kept |
| `sampleDirs` | `TERM_MPC_SAMPLES_DIR` (several: `:`-separated) | `~/Music/term-mpc` | `~/Music/term-mpc` | your sample folders, each a root of SAMPLE SELECT's USER tree |
| `exportDir` | `TERM_MPC_EXPORT_DIR` | where the takes go | where the takes go | song and sequence exports (mixdowns) |
| `recordingsDir` | `TERM_MPC_RECORD_DIR` | `~/Library/Application Support/term-mpc/recordings` | `$XDG_DATA_HOME/term-mpc-data/recordings` | takes when no project folder is in use (`TERM_MPC_STATE`). A project's takes go in its `samples/`; the variable redirects those too |
| `cacheDir` | `TERM_MPC_CACHE_DIR` | `~/Library/Caches/term-mpc` | `$XDG_CACHE_HOME/term-mpc` (`~/.cache/term-mpc`) | the compiled audio helpers; safe to delete |
| `audio.sink` | `TERM_MPC_SINK` | `auto` | `auto` | the output (see [audio](audio.md)) |
| `audio.latencyMs` | `TERM_MPC_SINK_LATENCY_MS` | `30` | `30` | the buffer the Linux players are asked for |
| `audio.leadFrames` | `TERM_MPC_LEAD_FRAMES` | `1024` | `1024` | frames queued ahead of the device |
| `audio.input` | `TERM_MPC_INPUT` | none | none | input device name, index (`3` or `":3"`), or `default`; wins over the one last chosen in the app |
| `autoSave` | `TERM_MPC_AUTOSAVE` (`on`/`off`) | `true` | `true` | background saving (quit and project switches always save) |
| `autoSaveSeconds` | `TERM_MPC_AUTOSAVE_SEC` | `1` | `1` | how often the project is checked for changes |

`TERM_MPC_STATE` names a single project file to use instead of the projects
folder (no import, no last-opened pointer). Tests use it to stay away from
your projects. The audio variables are listed in [audio](audio.md#variables).

## Storage layout

```
~/.config/term-mpc/config.json            settings (XDG_CONFIG_HOME)
<projectsDir>/                            default: the data folder's projects/
  settings.json                           the last-opened project, app settings
  <name>/project.json                     one project (song) per folder
  <name>/samples/                         the samples it uses, its takes
  <name>/.term-mpc.lock                   while a term-mpc has it open
  .working/                               unsaved work (New Project, a demo, a kit)
  .trash/<name>/                          deleted projects; move one back to restore it
<sampleDirs>                              your own samples (read, never written)
<recordingsDir>                           takes when TERM_MPC_STATE is in use
<cacheDir>                                the compiled audio helpers
```

The data folder is `~/Library/Application Support/term-mpc` on macOS and
`$XDG_DATA_HOME/term-mpc-data` (`~/.local/share/term-mpc-data`) on Linux.
The shipped `samples/` and `content/` (one-shots, the demo and kits) are
read-only.

## Upgrading from an older checkout

An installed term-mpc always kept projects in the data folder's `projects/`,
which is still the default. A checkout used to keep them in `projects/`
inside the app folder:

- If that folder holds projects, nothing sets `projectsDir`, and the default
  folder has none, the app keeps using it and says so.
- If the default folder has projects too, the default is used, and the
  status line, `term-mpc list` and `term-mpc config` name the app folder and
  what to do, until every project in it is also in the folder in use.
- `term-mpc config move-projects` copies the app folder's projects (with
  `.working/` and `settings.json` when the default folder has none) to the
  default folder, checked as `config move` does, and leaves the originals. It
  refuses, copying nothing, if a project name is already taken there.

Nothing is moved or deleted automatically.

## Tests and demos never see your settings

`just test` points every folder and `XDG_CONFIG_HOME` at a scratch folder
(`TERM_MPC_TEST_SCRATCH`, default `/tmp/term-mpc-test`). A headless run
(`TERM_MPC_SMOKE=1`) replaces any folder setting outside a temp folder with a
fresh temp folder, reads no config file outside one, and uses the null sink
unless one is named. The demo launchers pin every folder under their `/tmp`
folder and refuse to start otherwise.

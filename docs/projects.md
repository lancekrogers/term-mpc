# Projects, the sample browser and the command line

Each project is one song in its own folder, with the samples it uses beside
it. There is no limit on how many you keep. Lesson 7, [Projects](lessons/07-projects.md), walks the basics.

## How projects are kept

- A project is `<projects folder>/<name>/project.json`, with its samples in
  `<name>/samples/`. Where the projects folder is: see
  [configuration](configuration.md).
- The current project's name is always on screen.
- **Saving:** the project auto-saves in the background and on quit
  (`autoSave` turns off the background part). `ctrl+s` saves now. Switching
  projects saves first and stops the transport.
- **Unsaved work:** a New Project, a demo or a kit stays in `.working/` in
  the projects folder until Save Project names it.
- **Launch:** the last project opened reopens. A first launch with an old
  `state.json` and no projects imports it once as a named project (the file
  is left alone). With neither, a copy of the demo opens.
- Saving copies every sample the project uses from outside the shipped
  `samples/` and `content/` into its folder. Demos and kits ship read-only in
  `content/`.

## The PROJECT menu

SHIFT+pad 16 (`$`). The hardware's three items come first:

- **Load Project:** Demos, Kits and User. In Kits, the encoder push loads the
  kit with its sequences; B3 LOAD KIT loads only its pads and samples.
- **Save Project** asks for a name. Type it, or use the encoder, −/+ and
  B1-B3 as on the hardware. `enter` saves, `esc` cancels.
- **New Project** clears the project after B3 confirms.

Then the ones a terminal has room for:

- **Projects:** saved projects, most recently changed first; `•` marks the
  current one. A push opens one.
- **Save As:** a copy under a new name, which becomes current. A taken name
  is refused.
- **Rename** and **Duplicate** pick a project, then ask for the name.
  Renaming the open project keeps it playing (its undo history starts over).
- **Delete** picks a project and asks again; only B3 goes ahead. The folder
  moves into `.trash/` in the projects folder, so nothing is erased: move it
  back out to restore it. Deleting the same name again keeps both (`Beat`,
  `Beat (2)`). Deleting the open project takes its latest changes into the
  trash with it and opens the most recent other one.
- **Storage** shows the projects folder, the sample folders, and where takes,
  exports and the config file are. Push on a folder to type a new one; B2
  REMOVE drops a sample folder from the list (the folder stays). Changes go
  to the config file and apply at once. A new projects folder works like
  `term-mpc config move`.

**Names.** A name keeps letters (any script), digits, spaces, `-`, `_` and
`.`; anything else becomes `-`, leading dots go, and it is cut at 48
characters. It needs at least one letter or digit. Names that differ only in
case are the same project: Save Project asks before replacing it, and Save
As, Rename and Duplicate refuse it, as they refuse a name already used by any
file in the projects folder.

**One project, one term-mpc.** A project open in another term-mpc (its
`.term-mpc.lock` names the process) cannot be opened, renamed or deleted from
a second one, and `term-mpc <name>` says so and exits. If a second one starts
on it anyway (it was the last project), it opens without saving and says so;
Save As keeps a copy. A lock left by a crashed term-mpc is taken over.

## The sample browser

SAMPLE SELECT (`;`):

- The encoder (or `↑`/`↓`) moves. A push opens a folder, or loads the file
  onto the selected pad.
- B1 goes back. B3 turns auto-preview on or off.
- B2 switches between INTERNAL (`samples/`) and USER: this project's samples,
  each of your sample folders (`sampleDirs`, default `~/Music/term-mpc`) and
  the projects folder.

WAV files are used in place. mp3, aif/aiff, flac and ogg are converted once
(with `ffmpeg`) to a WAV in the project's samples. SHIFT+SAMPLE SELECT (`:`)
saves the selected sample under a new name.

## The two resets

MIDI CONFIG (SHIFT+pad 8, `F`), each behind B3 YES / B1 NO:

- **Reset Settings** returns the takeover modes, the input device and the
  intro to their defaults.
- **Reset Data** deletes only what the app wrote: the projects, the takes in
  the record folder and the old `state.json`. It never touches `samples/`,
  `content/` or your sample folders.

## Command line

```
term-mpc                           open the last project
term-mpc "My Beat"                 open that project (offers to create it)
term-mpc new "My Beat"             create a new project and open it (also --new)
term-mpc list                      projects, most recent first, with length (also --list)
term-mpc config                    the settings in effect and where each came from
term-mpc config init               write a commented config file (never replaces one)
term-mpc config set <setting> <value>   change one setting in the config file
term-mpc config unset <setting>    put one setting back to its default
term-mpc config move <folder>      copy every project to <folder>, check it, then use it
term-mpc config move-projects      copy an older checkout's projects/ to the default folder
term-mpc -- list                   open a project whose name is a command word
term-mpc help | version            (also --help, --version)
```

From a checkout: `just run list` or `npm start -- list`.

- A mistake in the arguments prints one line and exits with status 2; the
  interface does not start.
- `term-mpc <name>` exits with status 1, opening nothing, when the project's
  `project.json` cannot be read or the project is open in another term-mpc.

```
$ term-mpc list
projects in ~/Library/Application Support/term-mpc/projects
  Old Beat   2026-12-10 15:15  just now    0:41  song, 8 parts
  My Beat    2026-12-10 15:14  just now       -  empty
```

The length is the song's, or the first sequence with notes when the song is
empty.

### Moving the projects folder

`config set projectsDir <folder>` only changes the setting: projects already
in the old folder stay there, and it says so. To take them along, use
`config move <folder>`:

1. It refuses, changing nothing, when the folder is the same one, inside the
   current one (or the other way round), a file, or holds a project with the
   same name; or when a project is open in a running term-mpc.
2. It copies every project, `.working/`, `.trash/` and `settings.json` into a
   staging folder inside the target and compares every file byte for byte.
   An existing `settings.json` in the target is kept; an existing `.trash/`
   gets this one inside it as a folder.
3. Only then does it move the copies into place and write `projectsDir` to
   the config file.

A failure or interruption leaves your projects where they were and in use. A
leftover `.term-mpc-copying` folder in the target is a partial copy; the next
attempt replaces it. The old folder is never deleted: remove it yourself.

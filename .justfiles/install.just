# Install recipes. The app is copied out of the checkout, so the installed
# command keeps working when the checkout changes or moves.

set working-directory := '..'

# Install to ~/.local (override: just install to /some/prefix)
[private]
default: (to env("HOME") / ".local")

# Show available install commands
help:
    @just --list --unsorted --justfile {{source_file()}}

# Copy the app to <prefix>/share/term-mpc and put term-mpc in <prefix>/bin
to prefix:
    sh .justfiles/scripts/install.sh "{{prefix}}"

# Run the installed command from this checkout instead (for development)
link prefix=(env("HOME") / ".local"):
    sh .justfiles/scripts/install.sh "{{prefix}}" --link

# Remove the term-mpc command; prints what else is left on disk
remove prefix=(env("HOME") / ".local"):
    sh .justfiles/scripts/uninstall.sh "{{prefix}}"

# Everyday recipes, imported at the top level.

# Install dependencies
setup:
    npm ci

# Run the device from this checkout
run *args:
    node --experimental-strip-types src/app.ts {{args}}

# Check Node, the C compiler, ffmpeg and the audio helper
doctor:
    sh .justfiles/scripts/doctor.sh

# Everything that must pass before a commit
check:
    just test all

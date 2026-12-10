#!/usr/bin/env just --justfile
# term-mpc — a terminal take on the MPC Sample. Run `just` for the groups.

set dotenv-load := false

[doc('Install the term-mpc command')]
mod install '.justfiles/install.just'

[doc('Tests: unit, headless smoke, pty lifecycle')]
mod test '.justfiles/test.just'

[doc('Recorded demo with captured sound')]
mod demo '.justfiles/demo.just'

import '.justfiles/dev.just'

[private]
@default:
    just --list --unsorted

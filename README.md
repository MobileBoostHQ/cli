# MobileBoost CLI

Have a MobileBoost test agent test your change on a real device, from a terminal or a
coding agent. A thin client for the `/feature-tests` REST API: plain Node, no dependencies.

```bash
export MOBILEBOOST_API_KEY=mb_live_...   # Settings > API Keys, a full-access key

mobileboost feature-test run --build app-debug.apk \
  --description "Kit search ignores case. On the Kits tab, typing drill finds Drill."
```

`run` starts the test and stays with it to the verdict. It prints progress, and when the
test agent has a question it asks you on the terminal. `feature-test start` and
`feature-test wait` do the same in separate steps, for a shell that cannot hold a command
for the length of a test.

Every command prints JSON; a test comes with a `nextStep` that says what to do next.
`mobileboost --help` lists the commands, options and exit codes.

Install with `npm install -g mobileboost` (Node 20 or newer). No dependencies, no install
scripts.

Behind a corporate proxy, Node does not use `HTTPS_PROXY` by itself: on Node 24 or newer
set `NODE_USE_ENV_PROXY=1` next to it.

## For coding agents

- `mobileboost skill install` writes the skill to `.claude/skills/mobileboost-feature-test/`.
  It leaves an edited skill alone unless you pass `--force`.
- `mobileboost agent-instructions >> AGENTS.md` adds the same instructions for agents
  without skills.

The skill is in `skill/SKILL.md`. It also covers the same calls with `curl`, for a machine
where the command cannot be installed.

## Development

`npm test` runs the tests against a stand-in server. Set `MOBILEBOOST_API_URL` to point the
command at another backend: it must be https, or on this machine.

## Security

The API key is read from `MOBILEBOOST_API_KEY`, sent only as a header to the API, and never
printed. The command sends what you pass it (the build, the brief, your answers) and
nothing else from your machine. Report a vulnerability through
https://github.com/MobileBoostHQ/cli/security/advisories/new.

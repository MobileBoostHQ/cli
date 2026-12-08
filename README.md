# MobileBoost CLI

Have a MobileBoost test agent test your change on a real device, from a terminal or a
coding agent. A thin client for the `/feature-tests` REST API: plain Node, no dependencies.

```bash
export MOBILEBOOST_API_KEY=mb_live_...   # a full-access key: platform.mobileboost.io/settings/api-keys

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

- `mobileboost skill install` writes the Claude Code skill for you alone, to
  `~/.claude/skills/mobileboost-feature-test/`. Try it there first.
- `mobileboost skill install --project` writes it to `.claude/skills/` at the top of the
  current repository, for everyone who works in it once you commit it. Do that in a pull
  request your team reviews.
- An edited skill, or one an older version wrote, is kept unless you pass `--force`. The
  installed `SKILL.md` says which version wrote it.
- `mobileboost agent-instructions install` adds a short section to `AGENTS.md` (or
  `--file CLAUDE.md`) that tells agents without skills to run `mobileboost
  agent-instructions` when they need it. The full instructions stay out of the file, so
  they do not take up room in every session. Running it again updates the section.

The skill starts a test when you ask for one, or when your repository's own instructions
say a change needs one: every test counts against your organisation's monthly allowance.

The skill is in `skill/`: `SKILL.md`, `references/tunnels.md` on MobileBoost Local
tunnels for a backend only your network reaches, and `references/rest-api.md` with the
same calls for `curl`. An agent reads a reference only when it needs it.
`mobileboost agent-instructions` prints all three, for agents that cannot use skills.

## Development

`npm test` runs the tests against a stand-in server. Set `MOBILEBOOST_API_URL` to point the
command at another backend: it must be https, or on this machine.

## Security

The API key is read from `MOBILEBOOST_API_KEY`, sent only as a header to the API, and never
printed. The command sends what you pass it (the build, the brief, your answers) and
nothing else from your machine. The package has no dependencies and no install scripts;
`npm pack mobileboost` downloads exactly what `npm install` runs, to read it first. Report
a vulnerability to support@mobileboost.io.

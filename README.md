# MobileBoost CLI

Test an iOS or Android change on a real phone, from your terminal or your coding agent.

You send a build and a short description of what changed. A [MobileBoost](https://www.mobileboost.io/) test agent installs the build on a real iPhone or Android phone, or on an emulator or simulator, finds the feature, checks what you described and tries to break it. You get back a verdict, the bugs with steps to reproduce, screenshots and a recording.

No test code to write. No access to your repository. The package has no dependencies and no install scripts.

- [Sample report, no sign-in](https://platform.mobileboost.io/pr-testing/tour)
- [Documentation](https://docs.mobileboost.io/pr-test-agent/cli)
- [What PR testing is](https://www.mobileboost.io/pr-testing)

## Quick start

You need Node 20 or newer and a MobileBoost account.

```bash
npm install -g mobileboost
```

Create a full-access API key at [platform.mobileboost.io/settings/api-keys](https://platform.mobileboost.io/settings/api-keys) and set it in your shell:

```bash
export MOBILEBOOST_API_KEY=mb_live_...
```

Start a test and stay with it until the verdict:

```bash
mobileboost feature-test run \
  --build app/build/outputs/apk/debug/app-debug.apk \
  --description "Kit search ignores case. On the Kits tab, typing drill in the search field finds Drill."
```

```text
Uploading app-debug.apk...
testing on Pixel 9 15.0
testing on Pixel 9 15.0: 3 checks, 0 bugs so far
completed on Pixel 9 15.0
```

A test takes 5 to 45 minutes, plus any wait for a free device.

## Use it from Claude Code, Cursor or Codex

Start your coding agent from a shell that has `MOBILEBOOST_API_KEY` set, then give it the instructions once:

| Your agent | Command |
|---|---|
| Claude Code, for you | `mobileboost skill install` |
| Claude Code, for your team | `mobileboost skill install --project`, then commit the folder |
| Any other agent | `mobileboost agent-instructions install`, which adds a short section to `AGENTS.md` |

After that, ask in your own words:

```text
Build the app, then test the new "Cancel pickup" button on a MobileBoost device
before you tell me it's done.
```

Your agent builds the app, starts the test, answers the test agent's questions from the code, and reports the verdict with a link. Every test counts against your organisation's monthly allowance, so the agent starts one only when you ask, or when your repository's own instructions say a change needs one.

Prefer MCP? The same test agent is available through the [MobileBoost MCP server](https://docs.mobileboost.io/api/mcp).

## Write a description that works

The test agent knows only what you tell it. Answer 3 questions:

1. What changed?
2. Where is it, and how do you get there from the start of the app?
3. What should happen, including the edge cases that matter?

Add `--test-plan` for steps that must be covered and `--context` for accounts, data or the pull request text. All 3 options read a file with `@file`. Name test accounts by their [environment variables](https://docs.mobileboost.io/ai-sdet/configuration/environment-variables), never by their values.

## Choose the device

| You want | Add |
|---|---|
| A physical phone, always | `--physical` |
| An emulator or simulator | `--virtual` |
| A specific model | `--device "Pixel 9" --os-version 15.0` |
| No network | `--offline` (virtual devices only) |
| A backend only your network reaches | `--tunnel <name>`, see [tunnels](https://docs.mobileboost.io/tunnels/overview) |

Android builds (`.apk`) run on phones and emulators. An `.ipa` runs on iPhones. A simulator build (`.zip` or `.tar.gz` of the `.app`) runs on simulators.

## Fix a bug and test again

```bash
mobileboost feature-test retry FEATURE_TEST_ID --follow --build app-debug.apk
```

The retry keeps the description, platform and kind of device from the first test.

## Commands

| Command | What it does |
|---|---|
| `feature-test run` | Starts a test and stays until the verdict |
| `feature-test start` | Starts a test and returns at once |
| `feature-test wait <id>` | Waits for a result or a question |
| `feature-test answer <id> <questionId> "<text>"` | Answers the test agent |
| `feature-test retry <id>` | Runs the same test on a new build |
| `feature-test cancel <id>` | Stops a running test |
| `feature-test status <id>` | Prints the test as it is now |
| `feature-test list` | Lists recent tests and this month's usage |
| `build upload <file>` | Uploads a build and prints its `uploadId` |
| `skill install` | Writes the Claude Code skill |
| `agent-instructions` | Prints the instructions for any coding agent |

`mobileboost --help` lists every option.

## Scripts and CI

Every command prints JSON with a `nextStep` field that says what to do next.

| Exit code | Meaning |
|---|---|
| `0` | The feature passed, or the command did what you asked |
| `1` | The feature failed |
| `2` | Wrong usage, a missing API key, or a refused request |
| `3` | The test agent is waiting for an answer |
| `4` | The test is still running, run `wait` again |
| `5` | The test ended without a pass or fail verdict |
| `6` | MobileBoost could not be reached |

On GitHub, use the [MobileBoost GitHub Actions](https://github.com/MobileBoostHQ/actions) to start a test from a label or a `/mobileboost test` comment on a pull request.

Behind a corporate proxy on Node 24 or newer, set `NODE_USE_ENV_PROXY=1` next to `HTTPS_PROXY`.

## FAQ

**Does it run on real devices?** Yes. A test runs on a real phone when your organisation has one available for that platform, and on an emulator or simulator otherwise. `--physical` insists on a phone.

**What do you receive?** The build, your description and the answers you or your agent give. Your source code stays on your machine.

**Does it replace my regression suite?** No. A feature test checks one change, once. To check a flow on every build, use the [AI SDET](https://docs.mobileboost.io/ai-sdet/overview).

## Development

`npm test` runs the tests against a stand-in server. Set `MOBILEBOOST_API_URL` to point the command at another backend: it must be https, or on this machine.

## Security

The API key is read from `MOBILEBOOST_API_KEY`, sent only as a header to the API, and never printed. Report a vulnerability to support@mobileboost.io. See [SECURITY.md](SECURITY.md).

## License

MIT

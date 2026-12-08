# Changelog

## 1.0.1 (not released yet)

- `skill install` writes the skill for you alone, to `~/.claude/skills/`. `--project`
  writes it to `.claude/skills/` at the top of the repository, for the whole team.
- The installed `SKILL.md` says which version wrote it, and `skill install` names the
  older version it would replace.
- The skill starts a test when the user asks for one, or when the repository's own
  instructions say a change needs one. After a failed test it retries once, then asks.
- The `curl` calls moved to `references/rest-api.md` in the skill, read only when the
  command cannot be installed.
- New: `references/tunnels.md` in the skill says how to install, start and stop a
  MobileBoost Local tunnel (`mb-local`), with the guide's link. `agent-instructions` prints
  the reference files after the instructions, for agents without the skill.
- Where to create an API key is a link (https://platform.mobileboost.io/settings/api-keys)
  in the skill, the help, the error for a missing key and the `AGENTS.md` section.
- New: `agent-instructions install` adds a short section to `AGENTS.md` that points
  agents at `mobileboost agent-instructions`, and updates it in place when run again.

## 1.0.0 (2026-12-08)

- First release: `feature-test run`, `start`, `wait`, `status`, `answer`, `retry`,
  `cancel` and `list`, `build upload`, `skill install` and `agent-instructions`.

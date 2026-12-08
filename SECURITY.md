# Security

Please report a vulnerability to support@mobileboost.io rather than in a public issue.
Say what you found, how to reproduce it and which version you used
(`mobileboost --version`). Fixes ship as a new version on npm; only the latest version is
supported.

## What the command does with your data

- It reads the API key from `MOBILEBOOST_API_KEY` and sends it only as a header to
  `https://api.mobileboost.io` (or `MOBILEBOOST_API_URL`, which must be https or on this
  machine). It never prints the key and never follows a redirect.
- It sends what you pass it: the build, the brief, the test plan, the context and your
  answers. Nothing else leaves your machine.
- It has no dependencies, no install scripts and no telemetry. `npm pack mobileboost`
  downloads exactly what `npm install` runs, to read it first.

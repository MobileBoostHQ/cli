# MobileBoost Local tunnels

A feature test runs on a MobileBoost device, which cannot reach hosts that only the user's
machine or network can: a dev server on this laptop, a staging API behind a VPN. A
MobileBoost Local tunnel (the `mb-local` program) carries the device's requests for those
hosts, and only those, to this machine. Full guide:
https://docs.mobileboost.io/test-agent/local-testing

1. **Install `mb-local` once** (macOS and Linux; Windows and other options are in the
   guide). It checks the download's checksum. Skip it when
   `~/.mb-local/bin/mb-local version` already works.

   ```bash
   A=$(uname -m); case "$A" in x86_64) A=amd64;; aarch64|arm64) A=arm64;; esac
   F="$(uname -s | tr '[:upper:]' '[:lower:]')-$A"; B=https://get.mobileboost.io/mb-local/latest
   mkdir -p ~/.mb-local/bin && cd ~/.mb-local/bin
   curl -fsSL -o mb-local "$B/$F" && curl -fsSL -o SHA256SUMS "$B/SHA256SUMS"
   grep " $F\$" SHA256SUMS | sed "s/$F\$/mb-local/" | { command -v sha256sum >/dev/null && sha256sum -c - || shasum -a 256 -c -; } && chmod +x mb-local && ./mb-local version
   ```

2. **The key.** `mb-local` uses the same `MOBILEBOOST_API_KEY`, and it must be a
   full-access key. Never pass it with `--key`: it would show in the process list and the
   shell history.

3. **Start the tunnel** in the background, restricted to the hosts the app needs. It
   returns once the tunnel is connected:

   ```bash
   ~/.mb-local/bin/mb-local --daemon start --tunnel-name my-feature-test \
     --only-hosts 'staging.acme.internal,localhost:3000,mb-local.net:3000' --wait-for-ready 60s
   ```

4. **Test through it:** `mobileboost feature-test run --tunnel my-feature-test ...` (or
   `"tunnelName": "my-feature-test"` over the REST API).

5. **Stop it** when the user's testing is done, unless they want to keep it:
   `~/.mb-local/bin/mb-local --daemon stop --tunnel-name my-feature-test`. Check it with
   `~/.mb-local/bin/mb-local status --tunnel-name my-feature-test`.

**A server on this machine:** on the device, `localhost` is the device itself. Point the
build at `mb-local.net` with the same port instead (for example
`http://mb-local.net:3000`): it resolves to 127.0.0.1 and `mb-local` maps it back here.
The server must accept `Host: mb-local.net`.

**When it fails:** `mb-local doctor` checks the whole path and says what to fix, and
`mb-local network-requirements` prints what to ask a corporate network team for. Exit
codes: 10 the key was refused, 11 api.mobileboost.io unreachable, 12 the tunnel did not
come up, 13 the name is taken (add `--force` if it is yours), 14 a host rule was rejected,
15 the key may not open tunnels (it needs a full-access key). More:
https://docs.mobileboost.io/test-agent/local-testing-troubleshooting

If a command is denied or the tunnel does not come up, stop and tell the user what is
missing. Never start the test without the tunnel: the device would test the public
backend, not the change.

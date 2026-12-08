---
name: mobileboost-feature-test
description: Test a mobile app change on a real MobileBoost device before calling it done. Use after building or changing a feature users can see in an iOS or Android app, when asked to "test this on MobileBoost", "run a feature test", "verify this on a device" or "test PR #123", and when a MobileBoost feature test failed and needs a fix and a retry.
---

# Testing app changes with MobileBoost

MobileBoost tests one change on a real phone or a virtual device: its test agent uses the
build, follows your brief and reports a verdict with bugs, screenshots and a recording.
MobileBoost only receives the build and your description, never the repository.

A change users can see is not done until a MobileBoost feature test passes on it.

## Rules

- The API key is in `$MOBILEBOOST_API_KEY`. Never print it, never put it in a file, never
  ask the user to paste it into the chat. If it is not set, stop and ask the user to
  export it (web app, **Settings > API Keys**, a full-access key).
- Never guess how the app should behave. When the test agent asks a question, answer from
  the code or the pull request, or ask the user.
- Name test accounts by their MobileBoost environment variables (for example `TEST_EMAIL`
  and `TEST_PASSWORD`), never by value.
- If the app's backend is only reachable from the user's machine or network (localhost, a
  staging API behind a VPN), stop and ask the user: the test needs a MobileBoost Local
  tunnel, and without one it would test the public backend instead of the change.
- Retry a failed test at most 3 times, then report to the user.

## The brief

The test agent only knows what you tell it. A good `--description` answers three things:

1. What changed, in a sentence or two.
2. Where it is: the screen, and how to get there from the start of the app.
3. What should happen, including the edge cases that matter.

Put steps that must be covered in `--test-plan` and accounts, data or the pull request
link in `--context`.

## With the `mobileboost` command

Check with `mobileboost --version`. If it is missing, use curl (below), or ask the user
whether to install it with `npm install -g @mobileboost/cli` (needs Node 20 or newer).
Every command prints JSON with a `nextStep`: follow it.

```bash
# 1. Build the app, then start a test on that build.
mobileboost feature-test start \
  --build app/build/outputs/apk/debug/app-debug.apk \
  --description "Kit search ignores case. On the Kits tab, typing drill finds Drill." \
  --test-plan "1. Open Kits. 2. Search for drill. 3. The Drill kit is listed."

# 2. Wait. Run it again while it exits with 4 (still running).
mobileboost feature-test wait <featureTestId>

# 3. Exit code 3: the test agent asks. Answer each open question, then wait again.
mobileboost feature-test answer <featureTestId> <questionId> "The demo account is in TEST_EMAIL."

# 4. Exit code 1: the feature failed. Fix the bugs, build again, retry on the new build.
mobileboost feature-test retry <featureTestId> --build app/build/outputs/apk/debug/app-debug.apk
```

Exit codes of `wait`: 0 passed, 1 failed, 3 waiting for your answer, 4 still running,
5 ended without a pass or fail verdict (read `nextStep`), 2 a refused request.

A test takes 5 to 45 minutes, plus any wait for a free device. `wait` returns after about
100 seconds so it fits in one shell command; keep calling it. You can do other work in
between.

Other commands: `feature-test status <id>`, `feature-test cancel <id>`,
`feature-test list`, `build upload <file>`. Options for `start` include `--platform`,
`--minutes`, `--physical`, `--virtual`, `--device` with `--os-version`, `--offline`,
`--tunnel` and `--launch-param name=value`. `mobileboost --help` lists them all.

## With curl

The same calls over HTTPS, at `https://api.mobileboost.io`, each with
`-H "Authorization: Bearer $MOBILEBOOST_API_KEY"`:

| Step | Call |
|---|---|
| Upload the build | `POST /feature-tests/builds`, multipart: `-F "build=@app-debug.apk"`. Returns `uploadId`. |
| Start | `POST /feature-tests`, JSON: `description`, `testPlan`, `context`, `uploadId`, and optionally `platform` (`ios` or `android`), `minutes` (5 to 45), `usePhysicalDevice` (`false` for a virtual device, `true` for a phone), `tunnelName`. Returns `featureTestId` and `reportUrl`. |
| Wait | `GET /feature-tests/{id}?waitSeconds=40`, again and again until `status` is `completed`, `incomplete`, `error` or `cancelled`. |
| Answer | When `status` is `waiting_for_answer`: `POST /feature-tests/{id}/answers`, JSON: `questionId` (from `openQuestions`) and `answer`. |
| Retry | `POST /feature-tests/{id}/retry`, JSON: `uploadId` of the new build. Returns a new `featureTestId`. |
| Cancel | `POST /feature-tests/{id}/cancel` |

Send only the fields named here or in the reference: a field the API does not know is
refused with 422, not ignored. Every endpoint and field is listed at
https://docs.mobileboost.io/api/feature-tests.

An error answers with a JSON `detail` that says what went wrong: 400 a refused request,
401 the key, 404 no such test or build, 422 a wrong or unknown field, 429 an organisation
limit, 502 try again in a minute.

## Reading the result

- `verdict`: `passed`, `failed`, `blocked` (the test agent could not get to the feature) or
  `inconclusive`.
- `bugs`: each with steps to reproduce, expected and actual behaviour. Only bugs with scope
  `feature` are in your change; `outside` and `environment` are worth reporting to the
  user, not fixing as part of it.
- `checks`: everything the test agent verified, each with its result.
- `reportUrl`: the report page. Give the user the verdict and this link, and put them in
  the pull request description when there is one.
  `recordingUrl` and the screenshot links expire after an hour; the report page does not.

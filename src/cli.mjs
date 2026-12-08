// The MobileBoost command line: feature tests over the REST API.
//
// Everything goes to https://api.mobileboost.io with the API key in
// MOBILEBOOST_API_KEY. Results are JSON on stdout, so a coding agent can read
// them; anything meant for a person goes to stderr. No dependencies.

import { lstat, readFile, stat, mkdir, writeFile } from 'node:fs/promises'
import { openAsBlob } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

export const DEFAULT_API_URL = 'https://api.mobileboost.io'
export const API_KEYS_URL = 'https://platform.mobileboost.io/settings/api-keys'
export const TUNNEL_DOCS_URL = 'https://docs.mobileboost.io/test-agent/local-testing'
export const REST_DOCS_URL = 'https://docs.mobileboost.io/engineer-tooling/feature-testing-rest-api'

/** What the process exits with. An agent branches on these. */
export const EXIT = {
  ok: 0,
  failed: 1,
  usage: 2,
  needsAnswer: 3,
  stillRunning: 4,
  noVerdict: 5,
  /** MobileBoost could not be reached or something broke: it says nothing about the feature. */
  error: 6,
}

/** The API holds one read this long at most. */
const MAX_WAIT_SECONDS = 40
/** Under the two minutes most agents give a shell command by default. */
const DEFAULT_WAIT_TIMEOUT_SECONDS = 100
const FINISHED = ['completed', 'incomplete', 'error', 'cancelled']
/** How often a followed test is read again while a question nobody answers stays open. */
const OPEN_QUESTION_PAUSE_MS = 10_000
/** A read that comes back sooner than this without news was not held by the API. */
const QUICK_READ_MS = 2_000
const QUICK_READ_PAUSE_MS = 3_000
/** How long a wait rides out a network error, a 429 or a 5xx before it gives up. */
const RETRY_PAUSES_MS = [2_000, 5_000, 10_000, 20_000, 30_000, 30_000, 30_000, 30_000]
/** A brief read from a file is text someone wrote, not a log or a binary. */
const MAX_TEXT_FILE_BYTES = 100_000
const STATUSES = ['queued', 'waiting_for_device', 'testing', 'waiting_for_answer', 'finishing']
const VERDICTS = ['passed', 'failed', 'blocked', 'inconclusive']
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]']

const HERE = dirname(fileURLToPath(import.meta.url))

class UsageError extends Error {}

class ApiError extends Error {
  constructor(status, detail) {
    super(detail)
    this.status = status
  }

  /** Worth another try: the network, a rate limit, or a problem on the server's side. */
  get transient() {
    return this.status === 0 || this.status === 429 || this.status >= 500
  }
}

/** Text from the API on its way to a terminal: without the characters that steer one. */
function clean(text) {
  return String(text ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')
}

/** A value from the API that is put into a command for an agent to run. */
function safeId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id) ? id : '<featureTestId>'
}

const HELP = `mobileboost - have a MobileBoost test agent test your change on a device

Usage:
  mobileboost feature-test run --description <text> [options]     start and stay to the verdict
  mobileboost feature-test start --description <text> [options]
  mobileboost feature-test wait <featureTestId> [--timeout <seconds> | --follow]
  mobileboost feature-test status <featureTestId>
  mobileboost feature-test answer <featureTestId> <questionId> <answer>
  mobileboost feature-test retry <featureTestId> [--build <file> | --upload-id <id>] [options]
  mobileboost feature-test cancel <featureTestId>
  mobileboost feature-test list [--limit <n>]
  mobileboost build upload <file> [--platform ios|android]
  mobileboost agent-instructions
  mobileboost agent-instructions install [--file <path>]
  mobileboost skill install [--project | --dir <folder>] [--force]

Start options:
  --description <text>     What changed, where it is in the app, what should happen.
                           @file reads it from a file. Required. For a text that starts
                           with - or @, write --description="- like this".
  --test-plan <text>       Steps or checks the test agent must cover. @file works.
  --context <text>         Accounts, data, the pull request. @file works.
  --title <text>           A short name for the feature.
  --build <file>           Upload this .apk, .ipa, .zip or .tar.gz and test it.
  --upload-id <id>         Test a build that is already on MobileBoost.
  --bundle-id <id>         Test the app already installed on your organisation's device.
  --platform ios|android
  --minutes <n>            The test agent's time budget, 5 to 45. Default 45.
  --physical | --virtual   Insist on a phone, or ask for an emulator or simulator.
  --device <model>         For example "Pixel 9". Needs --os-version.
  --os-version <version>   For example 15.0.
  --offline                Test with the app's network switched off (virtual devices).
  --network-conditions <json>   Or @file with the JSON in it.
  --tunnel <name>          The MobileBoost Local tunnel the app reaches private hosts through
                           (localhost, a staging API behind a VPN). How to start one:
                           ${TUNNEL_DOCS_URL}
  --launch-param <name=value>   Repeatable.
  --wait                   Wait for the result (see "wait").
  --follow                 Stay until the test is over, however long it takes. "run" is
                           "start --follow"; "retry" and "wait" take it too. A question from
                           the test agent is asked on your terminal; without a terminal the
                           command exits with 3 for you to answer.
  --skip-questions         With --follow: never stop for a question. The test agent goes on
                           without the answer and the question is in the report.

Environment:
  MOBILEBOOST_API_KEY      A full-access API key, created at
                           ${API_KEYS_URL}. Required.
  MOBILEBOOST_API_URL      Default ${DEFAULT_API_URL}. Must be https.

An answer that starts with - goes after "--": answer <id> <questionId> -- "-1 is right".

For coding agents:
  skill install            Writes the Claude Code skill for you alone, to
                           ~/.claude/skills/mobileboost-feature-test/. --project writes it
                           to .claude/skills/ in this repository instead, for the whole team
                           once committed. --dir <folder> chooses another folder. An edited
                           or older skill is kept unless you pass --force.
  agent-instructions       Prints the instructions for any coding agent.
  agent-instructions install   Adds a short pointer to them to AGENTS.md in this repository
                           (--file chooses another file). Running it again updates the
                           pointer instead of adding a second one.

Output is JSON on stdout. A test comes with a "nextStep" that says what to do next;
an error is {"error": ...}.
Exit codes: 0 passed or done, 1 the feature failed, 2 wrong usage or a refused
request, 3 the test agent is waiting for an answer, 4 still running (call wait
again), 5 ended without a pass or fail verdict, 6 MobileBoost could not be reached
or something else went wrong: it says nothing about the feature, try again.
`

/** A value, or the contents of the file an "@path" names. */
async function textArg(value) {
  if (typeof value !== 'string' || !value.startsWith('@')) return value
  const file = value.slice(1)
  let text
  try {
    if ((await stat(file)).size > MAX_TEXT_FILE_BYTES) {
      throw new UsageError(`${file} is too large for a brief (over ${MAX_TEXT_FILE_BYTES} bytes)`)
    }
    text = await readFile(file, 'utf8')
  } catch (error) {
    if (error instanceof UsageError) throw error
    throw new UsageError(
      `Cannot read the file ${file}: a value that starts with @ names a file. ` +
        'For a text that starts with @, write the option as --name="@text".',
    )
  }
  if (text.includes('\u0000')) throw new UsageError(`${file} is not a text file`)
  return text.trim()
}

/** Where requests go: https only, except to this machine. Never with credentials in it. */
function apiBase(env) {
  const given = (env.MOBILEBOOST_API_URL || '').trim() || DEFAULT_API_URL
  let url
  try {
    url = new URL(given)
  } catch {
    throw new UsageError('MOBILEBOOST_API_URL is not a URL')
  }
  if (url.username || url.password) {
    throw new UsageError('MOBILEBOOST_API_URL must not contain a user name or password')
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOCAL_HOSTS.includes(url.hostname))) {
    throw new UsageError('MOBILEBOOST_API_URL must be https: the API key is sent to it')
  }
  return (url.origin + url.pathname).replace(/\/+$/, '')
}

function client(env, fetchImpl, io) {
  const key = (env.MOBILEBOOST_API_KEY || '').trim()
  if (!key) {
    throw new UsageError(
      `MOBILEBOOST_API_KEY is not set. Create a full-access key at ${API_KEYS_URL} ` +
        'and export it in your shell. Never paste it into a chat.',
    )
  }
  // Checked here, not by fetch: its complaint about a header quotes the header.
  if (!/^[\x21-\x7e]+$/.test(key)) {
    throw new UsageError(
      'MOBILEBOOST_API_KEY contains a space, a line break or another character a key ' +
        `cannot have. Copy it again from ${API_KEYS_URL}.`,
    )
  }
  const base = apiBase(env)
  if (base !== DEFAULT_API_URL) io.err(`Using the API at ${base}`)
  return async function call(method, path, { json, form } = {}) {
    const headers = { Authorization: `Bearer ${key}` }
    let body
    if (json !== undefined) {
      headers['Content-Type'] = 'application/json'
      body = JSON.stringify(json)
    } else if (form) {
      body = form
    }
    let response
    let text
    try {
      // The API never redirects: following one would hand the request to another host.
      response = await fetchImpl(base + path, { method, headers, body, redirect: 'error' })
      text = await response.text()
    } catch (error) {
      const reason = String(error.cause?.message || error.message).split(key).join('***')
      throw new ApiError(0, `Could not reach ${base}: ${reason}`)
    }
    let data = null
    try {
      data = text ? JSON.parse(text) : null
    } catch {
      // Not JSON: a proxy's error page. The status is what there is to say.
    }
    if (!response.ok) {
      const detail = data && data.detail !== undefined ? data.detail : text.slice(0, 300)
      throw new ApiError(
        response.status,
        typeof detail === 'string' ? detail : validationText(detail),
      )
    }
    if (data === null || typeof data !== 'object' || Array.isArray(data)) {
      // A proxy's or a maintenance page answering 200 is not the API.
      throw new ApiError(0, `${base} did not answer with JSON: is something in between?`)
    }
    return data
  }
}

/** What to do with a test in this state, in this tool's own commands. */
export function nextStep(view) {
  const id = safeId(view.featureTestId)
  const status = [...STATUSES, ...FINISHED].includes(view.status) ? view.status : 'in an unknown state'
  const verdict = VERDICTS.includes(view.verdict) ? view.verdict : 'without a verdict'
  if (status === 'completed') {
    if (verdict === 'failed') {
      return (
        'Finished: the feature FAILED. Read the bugs (steps, expected, actual) and the failing ' +
        'checks, fix the code, build again and run `mobileboost feature-test retry ' +
        `${id} --build <file>\` to verify the fix. Bugs with scope "outside" or "environment" ` +
        'are not in your feature. Give your user the reportUrl.'
      )
    }
    if (verdict === 'passed') {
      return (
        'Finished: the feature PASSED. Tell your user, with the reportUrl as evidence (for ' +
        'example in the PR description).'
      )
    }
    if (view.questions && view.questions.length > 0) {
      return (
        'Finished without a verdict: the test agent needed answers (see "questions"). Answer ' +
        'from the code, the PR or your user, never by guessing, and start a new feature test ' +
        'with the answers added to --description or --context.'
      )
    }
    return (
      `Finished ${verdict}: see the summary for why the feature could not be tested fully. ` +
      'Add what is missing (where the feature is, an account, a launch parameter) and start ' +
      'a new feature test.'
    )
  }
  if (status === 'incomplete') {
    return (
      'The test agent stopped before its verdict (see "error"): what it recorded is real, but ' +
      `it did not finish. Run \`mobileboost feature-test retry ${id}\`, with more --minutes ` +
      'if it ran out of time.'
    )
  }
  if (status === 'error') {
    return (
      'The test ended without a verdict because of a problem on MobileBoost\'s side or with ' +
      `the build (see "error"). \`mobileboost feature-test retry ${id}\` is usually enough; ` +
      'tell your user if it fails the same way twice.'
    )
  }
  if (status === 'cancelled') return 'Cancelled. Nothing more will happen.'
  if (status === 'waiting_for_answer') {
    return (
      'The test agent is ASKING YOU (see "openQuestions"). Answer each one with ' +
      `\`mobileboost feature-test answer ${id} <questionId> "<answer>"\`, from the code, the ` +
      'PR or your user. Never guess how the app should behave: if only your user knows, ask ' +
      `them now. Then run \`mobileboost feature-test wait ${id}\` again (add --follow to stay ` +
      'until the test is over).'
    )
  }
  return (
    `Still ${status}. A test takes 5 to 45 minutes, longer while it waits for a device. Run ` +
    `\`mobileboost feature-test wait ${id}\` again, and keep doing so until it is finished. ` +
    'You can do other work in between.'
  )
}

/** The exit code a test's state stands for. */
export function exitCodeFor(view) {
  if (view.status === 'waiting_for_answer') return EXIT.needsAnswer
  if (!FINISHED.includes(view.status)) return EXIT.stillRunning
  if (view.status === 'completed' && view.verdict === 'passed') return EXIT.ok
  if (view.status === 'completed' && view.verdict === 'failed') return EXIT.failed
  return EXIT.noVerdict
}

function withNextStep(view) {
  return { ...view, nextStep: nextStep(view) }
}

async function uploadBuild(call, file, platform) {
  let stats
  try {
    stats = await stat(file)
  } catch {
    throw new UsageError(`Cannot read the build file ${file}`)
  }
  if (stats.isDirectory()) {
    throw new UsageError(`${file} is a folder: zip it first (an iOS .app goes into a .zip)`)
  }
  if (!stats.isFile() || stats.size === 0) throw new UsageError(`${file} is empty or not a file`)
  const form = new FormData()
  form.append('build', await openAsBlob(file), basename(file))
  if (platform) form.append('platform', platform)
  const uploaded = await call('POST', '/feature-tests/builds', { form })
  // Without it a start would quietly test the organisation's newest build instead.
  if (!uploaded.uploadId) throw new ApiError(0, 'The upload was accepted without an uploadId')
  return { ...uploaded, sizeBytes: stats.size }
}

function parsePlatform(value) {
  if (value === undefined) return undefined
  const platform = value.toLowerCase()
  if (platform !== 'ios' && platform !== 'android') {
    throw new UsageError("--platform must be 'ios' or 'android'")
  }
  return platform
}

function parseMinutes(value) {
  if (value === undefined) return undefined
  const minutes = Number(value)
  if (!Number.isInteger(minutes) || minutes < 5 || minutes > 45) {
    throw new UsageError('--minutes must be a whole number from 5 to 45')
  }
  return minutes
}

function parseLaunchParams(values, platform) {
  if (!values || values.length === 0) return undefined
  return values.map((entry) => {
    const at = entry.indexOf('=')
    if (at <= 0) throw new UsageError(`--launch-param takes name=value, got '${entry}'`)
    return {
      name: entry.slice(0, at),
      value: entry.slice(at + 1),
      platforms: platform ? [platform] : ['ios', 'android'],
    }
  })
}

const FOLLOW_OPTIONS = {
  follow: { type: 'boolean' },
  'skip-questions': { type: 'boolean' },
}

const BRIEF_OPTIONS = {
  description: { type: 'string' },
  'test-plan': { type: 'string' },
  context: { type: 'string' },
  title: { type: 'string' },
  build: { type: 'string' },
  'upload-id': { type: 'string' },
  minutes: { type: 'string' },
  'launch-param': { type: 'string', multiple: true },
  platform: { type: 'string' },
  wait: { type: 'boolean' },
  timeout: { type: 'string' },
  ...FOLLOW_OPTIONS,
}

const START_OPTIONS = {
  ...BRIEF_OPTIONS,
  'bundle-id': { type: 'string' },
  physical: { type: 'boolean' },
  virtual: { type: 'boolean' },
  device: { type: 'string' },
  'os-version': { type: 'string' },
  offline: { type: 'boolean' },
  'network-conditions': { type: 'string' },
  tunnel: { type: 'string' },
}

function parse(args, options, positionals = 0) {
  let parsed
  try {
    parsed = parseArgs({ args, options, allowPositionals: positionals > 0, strict: true })
  } catch (error) {
    throw new UsageError(error.message)
  }
  if (parsed.positionals.length !== positionals) {
    throw new UsageError(
      positionals === 0
        ? `Unexpected argument '${parsed.positionals[0]}'`
        : `Expected ${positionals} argument${positionals === 1 ? '' : 's'}, got ${parsed.positionals.length}`,
    )
  }
  return parsed
}

function parseTimeout(value) {
  if (value === undefined) return DEFAULT_WAIT_TIMEOUT_SECONDS
  const seconds = Number(value)
  if (!Number.isFinite(seconds) || seconds < 0) {
    throw new UsageError('--timeout must be a number of seconds')
  }
  return seconds
}

function pauseOf(io) {
  return io.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
}

/**
 * One read of a running test, held by the API for up to `hold` seconds. A network error,
 * a 429 or a 5xx is tried again for a few minutes: the test goes on meanwhile, and a
 * 45 minute wait must not end on one bad moment. An error that stays carries the id, so
 * whoever reads the output can pick the test up again.
 */
async function readTest(call, id, hold, io) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await call('GET', `/feature-tests/${encodeURIComponent(id)}?waitSeconds=${hold}`)
    } catch (error) {
      if (!(error instanceof ApiError)) throw error
      if (!error.transient || attempt >= RETRY_PAUSES_MS.length) {
        error.featureTestId = id
        throw error
      }
      io.err(`${clean(error.message)}. Trying again...`)
      await pauseOf(io)(RETRY_PAUSES_MS[attempt])
    }
  }
}

/** Read the test until it is finished, asks a question, or the time is up. */
async function waitFor(call, id, timeoutSeconds, io, now = Date.now) {
  const deadline = now() + timeoutSeconds * 1000
  for (;;) {
    const left = Math.max(0, Math.floor((deadline - now()) / 1000))
    const hold = Math.min(MAX_WAIT_SECONDS, left)
    const asked = now()
    const view = await readTest(call, id, hold, io)
    if (FINISHED.includes(view.status) || view.status === 'waiting_for_answer') return view
    if (now() >= deadline || hold === 0) return view
    // Something in between answered instead of holding the read: do not hammer the API.
    if (now() - asked < QUICK_READ_MS) await pauseOf(io)(QUICK_READ_PAUSE_MS)
  }
}

/**
 * Stay with the test until it is over: one command from start to verdict. Progress goes to
 * stderr. A question is asked on the terminal when there is one to ask on; otherwise the
 * test is handed back (exit 3) for the caller to answer, unless questions are skipped, in
 * which case the test agent goes on without the answer and the question lands in the report.
 */
async function follow(call, id, io, skipQuestions, now = Date.now) {
  const sleep = pauseOf(io)
  const passedOver = new Set()
  let said = ''
  for (;;) {
    const asked = now()
    const view = await readTest(call, id, MAX_WAIT_SECONDS, io)
    const progress = view.progress || {}
    const line =
      clean(view.status) +
      (view.device ? ` on ${clean(view.device)}` : '') +
      (progress.checksRecorded || progress.bugsReported
        ? `: ${progress.checksRecorded || 0} checks, ${progress.bugsReported || 0} bugs so far`
        : '')
    if (line !== said) io.err(line)
    said = line
    if (FINISHED.includes(view.status)) return view
    if (view.status !== 'waiting_for_answer') {
      if (now() - asked < QUICK_READ_MS) await sleep(QUICK_READ_PAUSE_MS)
      continue
    }
    const open = (view.openQuestions || []).filter((q) => !passedOver.has(q.questionId))
    if (!skipQuestions && !io.ask) return view
    for (const question of open) {
      // Asked once: whatever comes of it, the same question is not put again.
      passedOver.add(question.questionId)
      if (skipQuestions) {
        io.err(`Not answering ${clean(question.questionId)}: ${clean(question.question)}`)
        continue
      }
      io.err(`\nThe test agent asks (${clean(question.questionId)}): ${clean(question.question)}`)
      if (question.reason) io.err(`Why: ${clean(question.reason)}`)
      const answer = ((await io.ask('Your answer (empty to skip): ')) || '').trim()
      if (!answer) continue
      try {
        await call('POST', `/feature-tests/${encodeURIComponent(id)}/answers`, {
          json: { questionId: question.questionId, answer },
        })
      } catch (error) {
        // Answered elsewhere meanwhile, or no longer open: the test itself goes on.
        if (!(error instanceof ApiError)) throw error
        io.err(`The answer was not taken: ${clean(error.message)}`)
      }
    }
    // Nothing left to answer here: the test agent moves on by itself, so look again later.
    if (open.length === 0) await sleep(OPEN_QUESTION_PAUSE_MS)
  }
}

/** After a start or a retry: hand the test back at once, wait a while, or stay to the end. */
async function afterStart(call, started, values, timeoutSeconds, io) {
  if (values.follow) {
    io.err(`Started ${clean(started.featureTestId)}: ${clean(started.reportUrl)}`)
    return follow(call, started.featureTestId, io, values['skip-questions'])
  }
  if (!values.wait) return null
  io.err(`Started ${clean(started.featureTestId)}. Waiting...`)
  return waitFor(call, started.featureTestId, timeoutSeconds, io)
}

/** --network-conditions: a JSON object, given as text or as @file. */
async function networkConditions(values) {
  if (values['network-conditions'] === undefined) {
    return values.offline ? { offline: true } : undefined
  }
  if (values.offline) throw new UsageError('Pass --offline or --network-conditions, not both')
  let parsed
  try {
    parsed = JSON.parse(await textArg(values['network-conditions']))
  } catch (error) {
    if (error instanceof UsageError) throw error
    parsed = null
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new UsageError(
      '--network-conditions must be a JSON object, for example \'{"offline": true}\'. ' +
        'In PowerShell put it in a file and pass @file.',
    )
  }
  return parsed
}

async function briefFields(values, platform) {
  const body = {}
  const description = await textArg(values.description)
  if (description) body.description = description
  const testPlan = await textArg(values['test-plan'])
  if (testPlan) body.testPlan = testPlan
  const context = await textArg(values.context)
  if (context) body.context = context
  if (values.title) body.title = values.title
  const minutes = parseMinutes(values.minutes)
  if (minutes) body.minutes = minutes
  const launchParams = parseLaunchParams(values['launch-param'], platform)
  if (launchParams) body.launchParams = launchParams
  return body
}

async function start(call, args, io) {
  const { values } = parse(args, START_OPTIONS)
  // Everything is checked before the first request: an error after the start loses the test.
  const timeoutSeconds = parseTimeout(values.timeout)
  const platform = parsePlatform(values.platform)
  const body = await briefFields(values, platform)
  if (!body.description) {
    throw new UsageError(
      '--description is required: what changed, where it is in the app, and what should happen',
    )
  }
  if ([values.build, values['upload-id'], values['bundle-id']].filter(Boolean).length > 1) {
    throw new UsageError('Pass one of --build, --upload-id or --bundle-id')
  }
  if (values.physical && values.virtual) {
    throw new UsageError('Pass --physical or --virtual, not both')
  }
  if (Boolean(values.device) !== Boolean(values['os-version'])) {
    throw new UsageError('--device and --os-version go together')
  }
  if (platform) body.platform = platform
  if (values['bundle-id']) body.bundleId = values['bundle-id']
  if (values.physical) body.usePhysicalDevice = true
  if (values.virtual) body.usePhysicalDevice = false
  if (values.device) body.device = { device: values.device, osVersion: values['os-version'] }
  if (values.tunnel) body.tunnelName = values.tunnel
  const conditions = await networkConditions(values)
  if (conditions) body.networkConditions = conditions
  if (values.build) {
    io.err(`Uploading ${basename(values.build)}...`)
    body.uploadId = (await uploadBuild(call, values.build, platform)).uploadId
  } else if (values['upload-id']) {
    body.uploadId = values['upload-id']
  }
  const started = await call('POST', '/feature-tests', { json: body })
  const view = await afterStart(call, started, values, timeoutSeconds, io)
  if (!view) return { view: withNextStep(started), code: EXIT.ok }
  return { view: withNextStep(view), code: exitCodeFor(view) }
}

async function retry(call, args, io) {
  const { values, positionals } = parse(args, BRIEF_OPTIONS, 1)
  const [id] = positionals
  if (values.build && values['upload-id']) {
    throw new UsageError('Pass one of --build or --upload-id')
  }
  const timeoutSeconds = parseTimeout(values.timeout)
  const platform = parsePlatform(values.platform)
  const body = await briefFields(values, platform)
  if (values.build) {
    io.err(`Uploading ${basename(values.build)}...`)
    body.uploadId = (await uploadBuild(call, values.build, platform)).uploadId
  } else if (values['upload-id']) {
    body.uploadId = values['upload-id']
  }
  const started = await call('POST', `/feature-tests/${encodeURIComponent(id)}/retry`, {
    json: body,
  })
  const view = await afterStart(call, started, values, timeoutSeconds, io)
  if (!view) return { view: withNextStep(started), code: EXIT.ok }
  return { view: withNextStep({ ...view, retryOf: started.retryOf }), code: exitCodeFor(view) }
}

async function featureTest(call, [command, ...args], io) {
  switch (command) {
    case 'start':
      return start(call, args, io)
    case 'run':
      // Start and stay to the verdict.
      return start(call, [...args, '--follow'], io)
    case 'retry':
      return retry(call, args, io)
    case 'wait': {
      const { values, positionals } = parse(
        args,
        { timeout: { type: 'string' }, ...FOLLOW_OPTIONS },
        1,
      )
      const view = values.follow
        ? await follow(call, positionals[0], io, values['skip-questions'])
        : await waitFor(call, positionals[0], parseTimeout(values.timeout), io)
      return { view: withNextStep(view), code: exitCodeFor(view) }
    }
    case 'status': {
      const { positionals } = parse(args, {}, 1)
      const view = await call('GET', `/feature-tests/${encodeURIComponent(positionals[0])}`)
      // A read, not a wait: it succeeded whatever the test is doing.
      return { view: withNextStep(view), code: EXIT.ok }
    }
    case 'answer': {
      const { positionals } = parse(args, {}, 3)
      const [id, questionId, answer] = positionals
      const view = await call('POST', `/feature-tests/${encodeURIComponent(id)}/answers`, {
        json: { questionId, answer },
      })
      return { view: withNextStep(view), code: EXIT.ok }
    }
    case 'cancel': {
      const { positionals } = parse(args, {}, 1)
      const view = await call(
        'POST',
        `/feature-tests/${encodeURIComponent(positionals[0])}/cancel`,
      )
      return { view, code: EXIT.ok }
    }
    case 'list': {
      const { values } = parse(args, { limit: { type: 'string' } })
      const limit = values.limit === undefined ? 20 : Number(values.limit)
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
        throw new UsageError('--limit must be between 1 and 100')
      }
      return { view: await call('GET', `/feature-tests?limit=${limit}`), code: EXIT.ok }
    }
    default:
      throw new UsageError(
        command
          ? `Unknown command 'feature-test ${command}'. Run mobileboost --help.`
          : 'Which feature-test command? Run mobileboost --help.',
      )
  }
}

const SKILL_NAME = 'mobileboost-feature-test'
/** The skill's files, relative to its folder. */
const SKILL_FILES = ['SKILL.md', join('references', 'tunnels.md'), join('references', 'rest-api.md')]
const POINTER_START = '<!-- mobileboost:start'
const POINTER_END = '<!-- mobileboost:end -->'

async function packageVersion() {
  return JSON.parse(await readFile(join(HERE, '..', 'package.json'), 'utf8')).version
}

async function skillText() {
  return readFile(join(HERE, '..', 'skill', 'SKILL.md'), 'utf8')
}

/** The skill without its frontmatter: what goes into CLAUDE.md or AGENTS.md. */
export function instructionsFrom(skill) {
  return skill.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n+/, '')
}

/**
 * What `agent-instructions` prints, for an agent without the skill: the skill's text and,
 * after it, the reference files it points to, each under its name.
 */
async function instructionsText() {
  const parts = [instructionsFrom(await skillText()).trimEnd()]
  for (const file of SKILL_FILES.slice(1)) {
    const text = await readFile(join(HERE, '..', 'skill', file), 'utf8')
    parts.push(`---\n\n<!-- ${file.split('\\').join('/')} -->\n\n${text.trimEnd()}`)
  }
  return parts.join('\n\n')
}

/** The skill as installed: a line after the frontmatter says which version wrote it. */
export function stampSkill(skill, version, update = 'mobileboost skill install --force') {
  return skill.replace(
    /^(---\r?\n[\s\S]*?\r?\n---\r?\n)/,
    `$1<!-- Written by mobileboost ${version}. Update it with: ${update} -->\n`,
  )
}

/** The version a skill file says wrote it, or null. */
export function stampedVersion(text) {
  return /<!-- Written by mobileboost ([^ ]+)\. /.exec(text ?? '')?.[1] ?? null
}

/** The short AGENTS.md section that points an agent at the full instructions. */
export function instructionsPointer(version) {
  return [
    `${POINTER_START} written by mobileboost ${version}; \`mobileboost agent-instructions install\` updates it -->`,
    '## Testing app changes with MobileBoost',
    '',
    'When the user asks to test an iOS or Android change on MobileBoost, or these',
    'instructions require it, run `mobileboost agent-instructions` and follow what it prints.',
    `Without the command, use the REST API: ${REST_DOCS_URL}.`,
    `The API key is a full-access key from ${API_KEYS_URL}, in MOBILEBOOST_API_KEY.`,
    `A backend only this machine or network reaches needs a tunnel: ${TUNNEL_DOCS_URL}.`,
    POINTER_END,
  ].join('\n')
}

/** `text` with the pointer added, or the pointer already in it replaced. */
export function withPointer(text, pointer) {
  const start = text.indexOf(POINTER_START)
  if (start === -1) {
    if (!text) return pointer + '\n'
    return text + (text.endsWith('\n') ? '' : '\n') + '\n' + pointer + '\n'
  }
  const end = text.indexOf(POINTER_END, start)
  if (end === -1) throw new UsageError(`Found "${POINTER_START}" without "${POINTER_END}": fix the file by hand`)
  return text.slice(0, start) + pointer + text.slice(end + POINTER_END.length)
}

/** The top of the git repository `cwd` is in, or `cwd` outside one. */
async function repositoryRoot(cwd) {
  for (let folder = cwd; ; folder = dirname(folder)) {
    try {
      await lstat(join(folder, '.git'))
      return folder
    } catch {
      // Not here: look one folder up.
    }
    if (dirname(folder) === folder) return cwd
  }
}

/** The file's text, null when it does not exist; never through a link. */
async function readOwnFile(path) {
  try {
    if ((await lstat(path)).isSymbolicLink()) throw new UsageError(`${path} is a link: not writing through it`)
  } catch (error) {
    if (error instanceof UsageError) throw error
    return null
  }
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    throw new UsageError(`Cannot read ${path}: ${error.code || error.message}`)
  }
}

/** A folder we are about to write into must not be a link to somewhere else. */
async function refuseLinkedFolder(path) {
  try {
    if ((await lstat(path)).isSymbolicLink()) throw new UsageError(`${path} is a link: not writing through it`)
  } catch (error) {
    if (error instanceof UsageError) throw error
  }
}

async function writeOwnFile(path, text) {
  try {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, text)
  } catch (error) {
    throw new UsageError(`Cannot write ${path}: ${error.code || error.message}`)
  }
}

async function installSkill(args, env, cwd) {
  const { values } = parse(args, {
    dir: { type: 'string' },
    project: { type: 'boolean' },
    force: { type: 'boolean' },
  })
  if (values.dir && values.project) throw new UsageError('Pass --project or --dir, not both')
  const scope = values.dir ? 'dir' : values.project ? 'project' : 'user'
  const base =
    values.dir ||
    (values.project
      ? join(await repositoryRoot(cwd), '.claude', 'skills')
      : join(env.HOME || homedir(), '.claude', 'skills'))
  const folder = join(base, SKILL_NAME)
  const version = await packageVersion()
  const update = `mobileboost skill install${
    scope === 'project' ? ' --project' : scope === 'dir' ? ' --dir <folder>' : ''
  } --force`
  const wanted = {}
  for (const file of SKILL_FILES) {
    const text = await readFile(join(HERE, '..', 'skill', file), 'utf8')
    wanted[file] = file === 'SKILL.md' ? stampSkill(text, version, update) : text
  }
  await refuseLinkedFolder(folder)
  await refuseLinkedFolder(join(folder, 'references'))
  const existing = {}
  for (const file of SKILL_FILES) existing[file] = await readOwnFile(join(folder, file))
  const present = SKILL_FILES.some((file) => existing[file] !== null)
  const differs = SKILL_FILES.some((file) => existing[file] !== null && existing[file] !== wanted[file])
  const previousVersion = stampedVersion(existing['SKILL.md'])
  if (differs && !values.force) {
    const why =
      previousVersion && previousVersion !== version
        ? `was written by mobileboost ${previousVersion}, this is ${version}`
        : previousVersion
          ? 'was edited'
          : 'was edited or written by an earlier mobileboost'
    throw new UsageError(
      `The skill in ${folder} ${why}: pass --force to replace it (this drops any edits to it)`,
    )
  }
  for (const file of SKILL_FILES) {
    if (existing[file] !== wanted[file]) await writeOwnFile(join(folder, file), wanted[file])
  }
  return {
    installed: join(folder, 'SKILL.md'),
    scope,
    version,
    replaced: differs,
    ...(present && previousVersion !== version ? { previousVersion } : {}),
  }
}

async function installPointer(args, cwd) {
  const { values } = parse(args, { file: { type: 'string' } })
  const file = values.file || join(await repositoryRoot(cwd), 'AGENTS.md')
  const before = await readOwnFile(file)
  const after = withPointer(before ?? '', instructionsPointer(await packageVersion()))
  if (after === before) return { file, action: 'unchanged' }
  await writeOwnFile(file, after)
  return {
    file,
    action: before === null ? 'created' : before.includes(POINTER_START) ? 'updated' : 'added',
  }
}

/**
 * Run one command. `io.out` takes the JSON result, `io.err` what is meant
 * for a person. Returns the exit code.
 */
/** A 422 names each wrong field as {loc, msg}: say "minutes: ..." rather than print the JSON. */
function validationText(detail) {
  if (!Array.isArray(detail)) return JSON.stringify(detail)
  return detail
    .map((item) => {
      const field = (item?.loc || []).filter((part) => part !== 'body' && part !== 'query')
      const message = item?.type === 'extra_forbidden' ? 'is not a field of this request' : item?.msg
      return field.length ? `${field.join('.')}: ${message}` : String(message)
    })
    .join('; ')
}

export async function run(argv, env, io, fetchImpl = fetch) {
  const [group, ...rest] = argv
  try {
    if (!group || group === 'help' || argv.includes('--help') || argv.includes('-h')) {
      io.out(HELP)
      return EXIT.ok
    }
    if (group === '--version' || group === '-v') {
      io.out(await packageVersion())
      return EXIT.ok
    }
    if (group === 'agent-instructions') {
      if (rest[0] === 'install') {
        io.out(JSON.stringify(await installPointer(rest.slice(1), io.cwd || process.cwd()), null, 2))
        return EXIT.ok
      }
      parse(rest, {})
      io.out(await instructionsText())
      return EXIT.ok
    }
    if (group === 'skill') {
      if (rest[0] !== 'install') {
        throw new UsageError('Usage: mobileboost skill install [--project | --dir <folder>] [--force]')
      }
      io.out(JSON.stringify(await installSkill(rest.slice(1), env, io.cwd || process.cwd()), null, 2))
      return EXIT.ok
    }
    if (group === 'build') {
      if (rest[0] !== 'upload') throw new UsageError('Usage: mobileboost build upload <file> [--platform ios|android]')
      const { values, positionals } = parse(rest.slice(1), { platform: { type: 'string' } }, 1)
      const call = client(env, fetchImpl, io)
      const uploaded = await uploadBuild(call, positionals[0], parsePlatform(values.platform))
      io.out(JSON.stringify(uploaded, null, 2))
      return EXIT.ok
    }
    if (group === 'feature-test') {
      const { view, code } = await featureTest(client(env, fetchImpl, io), rest, io)
      io.out(JSON.stringify(view, null, 2))
      return code
    }
    throw new UsageError(`Unknown command '${group}'. Run mobileboost --help.`)
  } catch (error) {
    const said = { error: String(error?.message || error), status: null }
    if (error instanceof UsageError) {
      io.out(JSON.stringify(said, null, 2))
      io.err(said.error)
      return EXIT.usage
    }
    if (!(error instanceof ApiError)) {
      // A bug here or something odd on the way: never to be read as "the feature failed".
      io.out(JSON.stringify(said, null, 2))
      io.err(`Unexpected error: ${clean(said.error)}`)
      return EXIT.error
    }
    said.status = error.status || null
    if (error.featureTestId) {
      // The test was started and is most likely still going: say how to get back to it.
      const id = safeId(error.featureTestId)
      said.featureTestId = error.featureTestId
      said.nextStep =
        'The test is probably still running: only reading it failed. Do not start another ' +
        `one. Run \`mobileboost feature-test wait ${id} --follow\` in a minute.`
    }
    io.out(JSON.stringify(said, null, 2))
    io.err(
      error.transient
        ? `MobileBoost did not answer${error.status ? ` (${error.status})` : ''}: ${clean(said.error)}`
        : `MobileBoost refused the request (${error.status}): ${clean(said.error)}`,
    )
    return error.transient ? EXIT.error : EXIT.usage
  }
}

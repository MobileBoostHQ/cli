// The MobileBoost command line: feature tests over the REST API.
//
// Everything goes to https://api.mobileboost.io with the API key in
// MOBILEBOOST_API_KEY. Results are JSON on stdout, so a coding agent can read
// them; anything meant for a person goes to stderr. No dependencies.

import { readFile, stat, mkdir, writeFile } from 'node:fs/promises'
import { openAsBlob } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

export const DEFAULT_API_URL = 'https://api.mobileboost.io'

/** What the process exits with. An agent branches on these. */
export const EXIT = {
  ok: 0,
  failed: 1,
  usage: 2,
  needsAnswer: 3,
  stillRunning: 4,
  noVerdict: 5,
}

/** The API holds one read this long at most. */
const MAX_WAIT_SECONDS = 40
/** Under the two minutes most agents give a shell command by default. */
const DEFAULT_WAIT_TIMEOUT_SECONDS = 100
const FINISHED = ['completed', 'incomplete', 'error', 'cancelled']
/** How often a followed test is read again while a question nobody answers stays open. */
const OPEN_QUESTION_PAUSE_MS = 10_000

const HERE = dirname(fileURLToPath(import.meta.url))

class UsageError extends Error {}

class ApiError extends Error {
  constructor(status, detail) {
    super(detail)
    this.status = status
  }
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
  mobileboost skill install [--dir <folder>]

Start options:
  --description <text>     What changed, where it is in the app, what should happen.
                           @file reads it from a file. Required.
  --test-plan <text>       Steps or checks the test agent must cover. @file works.
  --context <text>         Accounts, data, the pull request. @file works.
  --title <text>           A short name for the feature.
  --build <file>           Upload this .apk, .ipa, .zip or .tar.gz and test it.
  --upload-id <id>         Test a build that is already on MobileBoost.
  --bundle-id <id>         Test the app already installed on your organisation's device.
  --platform ios|android
  --minutes <n>            The test agent's time budget, 5 to 45.
  --physical | --virtual   Insist on a phone, or ask for an emulator or simulator.
  --device <model>         For example "Pixel 9". Needs --os-version.
  --os-version <version>   For example 15.0.
  --offline                Test with the app's network switched off (virtual devices).
  --network-conditions <json>
  --tunnel <name>          The MobileBoost Local tunnel the app reaches private hosts through.
  --launch-param <name=value>   Repeatable.
  --wait                   Wait for the result (see "wait").
  --follow                 Stay until the test is over, however long it takes. "run" is
                           "start --follow"; "retry" and "wait" take it too. A question from
                           the test agent is asked on your terminal; without a terminal the
                           command exits with 3 for you to answer.
  --skip-questions         With --follow: never stop for a question. The test agent goes on
                           without the answer and the question is in the report.

Environment:
  MOBILEBOOST_API_KEY      A full-access API key (Settings > API Keys). Required.
  MOBILEBOOST_API_URL      Default ${DEFAULT_API_URL}

Output is JSON on stdout, with a "nextStep" that says what to do next.
Exit codes: 0 passed or done, 1 the feature failed, 2 wrong usage or a refused
request, 3 the test agent is waiting for an answer, 4 still running (call wait
again), 5 ended without a pass or fail verdict.
`

/** A value, or the contents of the file an "@path" names. */
async function textArg(value) {
  if (typeof value !== 'string' || !value.startsWith('@')) return value
  try {
    return (await readFile(value.slice(1), 'utf8')).trim()
  } catch {
    throw new UsageError(`Cannot read ${value.slice(1)}`)
  }
}

function client(env, fetchImpl) {
  const key = (env.MOBILEBOOST_API_KEY || '').trim()
  if (!key) {
    throw new UsageError(
      'MOBILEBOOST_API_KEY is not set. Create a full-access key in the web app under ' +
        'Settings > API Keys and export it in your shell. Never paste it into a chat.',
    )
  }
  const base = (env.MOBILEBOOST_API_URL || DEFAULT_API_URL).replace(/\/+$/, '')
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
    try {
      response = await fetchImpl(base + path, { method, headers, body })
    } catch (error) {
      throw new ApiError(0, `Could not reach ${base}: ${error.cause?.message || error.message}`)
    }
    const text = await response.text()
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
    return data
  }
}

/** What to do with a test in this state, in this tool's own commands. */
export function nextStep(view) {
  const id = view.featureTestId
  const { status, verdict } = view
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
        'Finished: the feature PASSED. Tell your user, with the reportUrl and recordingUrl as ' +
        'evidence (for example in the PR description).'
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
  let size
  try {
    size = (await stat(file)).size
  } catch {
    throw new UsageError(`Cannot read the build file ${file}`)
  }
  const form = new FormData()
  form.append('build', await openAsBlob(file), basename(file))
  if (platform) form.append('platform', platform)
  const uploaded = await call('POST', '/feature-tests/builds', { form })
  return { ...uploaded, sizeBytes: size }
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
  if (!Number.isInteger(minutes) || minutes <= 0) {
    throw new UsageError('--minutes must be a whole number')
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

/** Read the test until it is finished, asks a question, or the time is up. */
async function waitFor(call, id, timeoutSeconds, now = Date.now) {
  const deadline = now() + timeoutSeconds * 1000
  for (;;) {
    const left = Math.max(0, Math.floor((deadline - now()) / 1000))
    const hold = Math.min(MAX_WAIT_SECONDS, left)
    const view = await call(
      'GET',
      `/feature-tests/${encodeURIComponent(id)}?waitSeconds=${hold}`,
    )
    if (FINISHED.includes(view.status) || view.status === 'waiting_for_answer') return view
    if (now() >= deadline || hold === 0) return view
  }
}

/**
 * Stay with the test until it is over: one command from start to verdict. Progress goes to
 * stderr. A question is asked on the terminal when there is one to ask on; otherwise the
 * test is handed back (exit 3) for the caller to answer, unless questions are skipped, in
 * which case the test agent goes on without the answer and the question lands in the report.
 */
async function follow(call, id, io, skipQuestions) {
  const sleep = io.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
  const passedOver = new Set()
  let said = ''
  for (;;) {
    const view = await call(
      'GET',
      `/feature-tests/${encodeURIComponent(id)}?waitSeconds=${MAX_WAIT_SECONDS}`,
    )
    const progress = view.progress || {}
    const line =
      `${view.status}` +
      (view.device ? ` on ${view.device}` : '') +
      (progress.checksRecorded || progress.bugsReported
        ? `: ${progress.checksRecorded || 0} checks, ${progress.bugsReported || 0} bugs so far`
        : '')
    if (line !== said) io.err(line)
    said = line
    if (FINISHED.includes(view.status)) return view
    if (view.status !== 'waiting_for_answer') continue
    const open = (view.openQuestions || []).filter((q) => !passedOver.has(q.questionId))
    if (!skipQuestions && !io.ask) return view
    for (const question of open) {
      if (skipQuestions) {
        io.err(`Not answering ${question.questionId}: ${question.question}`)
        passedOver.add(question.questionId)
        continue
      }
      io.err(`\nThe test agent asks (${question.questionId}): ${question.question}`)
      if (question.reason) io.err(`Why: ${question.reason}`)
      const answer = (await io.ask('Your answer (empty to skip): ')).trim()
      if (!answer) {
        passedOver.add(question.questionId)
        continue
      }
      await call('POST', `/feature-tests/${encodeURIComponent(id)}/answers`, {
        json: { questionId: question.questionId, answer },
      })
    }
    // Nothing left to answer here: the test agent moves on by itself, so look again later.
    if (open.length === 0) await sleep(OPEN_QUESTION_PAUSE_MS)
  }
}

/** After a start or a retry: hand the test back at once, wait a while, or stay to the end. */
async function afterStart(call, started, values, io) {
  if (values.follow) {
    io.err(`Started ${started.featureTestId}: ${started.reportUrl}`)
    return follow(call, started.featureTestId, io, values['skip-questions'])
  }
  if (!values.wait) return null
  io.err(`Started ${started.featureTestId}. Waiting...`)
  return waitFor(call, started.featureTestId, parseTimeout(values.timeout))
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
  if (values['network-conditions']) {
    try {
      body.networkConditions = JSON.parse(values['network-conditions'])
    } catch {
      throw new UsageError('--network-conditions must be JSON, for example \'{"offline": true}\'')
    }
  } else if (values.offline) {
    body.networkConditions = { offline: true }
  }
  if (values.build) {
    io.err(`Uploading ${basename(values.build)}...`)
    body.uploadId = (await uploadBuild(call, values.build, platform)).uploadId
  } else if (values['upload-id']) {
    body.uploadId = values['upload-id']
  }
  const started = await call('POST', '/feature-tests', { json: body })
  const view = await afterStart(call, started, values, io)
  if (!view) return { view: withNextStep(started), code: EXIT.ok }
  return { view: withNextStep(view), code: exitCodeFor(view) }
}

async function retry(call, args, io) {
  const { values, positionals } = parse(args, BRIEF_OPTIONS, 1)
  const [id] = positionals
  if (values.build && values['upload-id']) {
    throw new UsageError('Pass one of --build or --upload-id')
  }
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
  const view = await afterStart(call, started, values, io)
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
        : await waitFor(call, positionals[0], parseTimeout(values.timeout))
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
        json: { questionId, answer: await textArg(answer) },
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

async function skillText() {
  return readFile(join(HERE, '..', 'skill', 'SKILL.md'), 'utf8')
}

/** The skill without its frontmatter: what goes into CLAUDE.md or AGENTS.md. */
export function instructionsFrom(skill) {
  return skill.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n+/, '')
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
    if (!group || group === '--help' || group === '-h' || group === 'help') {
      io.out(HELP)
      return EXIT.ok
    }
    if (group === '--version' || group === '-v') {
      const pkg = JSON.parse(await readFile(join(HERE, '..', 'package.json'), 'utf8'))
      io.out(pkg.version)
      return EXIT.ok
    }
    if (group === 'agent-instructions') {
      parse(rest, {})
      io.out(instructionsFrom(await skillText()).trimEnd())
      return EXIT.ok
    }
    if (group === 'skill') {
      if (rest[0] !== 'install') throw new UsageError('Usage: mobileboost skill install [--dir <folder>]')
      const { values } = parse(rest.slice(1), { dir: { type: 'string' } })
      const folder = join(values.dir || join('.claude', 'skills'), 'mobileboost-feature-test')
      await mkdir(folder, { recursive: true })
      const target = join(folder, 'SKILL.md')
      await writeFile(target, await skillText())
      io.out(JSON.stringify({ installed: target }, null, 2))
      return EXIT.ok
    }
    if (group === 'build') {
      if (rest[0] !== 'upload') throw new UsageError('Usage: mobileboost build upload <file> [--platform ios|android]')
      const { values, positionals } = parse(rest.slice(1), { platform: { type: 'string' } }, 1)
      const call = client(env, fetchImpl)
      const uploaded = await uploadBuild(call, positionals[0], parsePlatform(values.platform))
      io.out(JSON.stringify(uploaded, null, 2))
      return EXIT.ok
    }
    if (group === 'feature-test') {
      const { view, code } = await featureTest(client(env, fetchImpl), rest, io)
      io.out(JSON.stringify(view, null, 2))
      return code
    }
    throw new UsageError(`Unknown command '${group}'. Run mobileboost --help.`)
  } catch (error) {
    if (error instanceof UsageError) {
      io.err(error.message)
      return EXIT.usage
    }
    if (error instanceof ApiError) {
      io.out(JSON.stringify({ error: error.message, status: error.status || null }, null, 2))
      io.err(error.status ? `MobileBoost refused the request (${error.status}): ${error.message}` : error.message)
      return EXIT.usage
    }
    throw error
  }
}

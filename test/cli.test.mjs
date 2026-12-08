import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'

import { EXIT, exitCodeFor, instructionsFrom, nextStep, run } from '../src/cli.mjs'

// A stand-in for the API: it records each request and answers from a queue.
let server
let base
let requests
let answers

before(async () => {
  server = createServer((req, res) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      const body = Buffer.concat(chunks)
      requests.push({
        method: req.method,
        url: req.url,
        auth: req.headers.authorization,
        type: req.headers['content-type'] || '',
        body,
      })
      const next = answers.shift() || { status: 500, json: { detail: 'no answer queued' } }
      res.writeHead(next.status || 200, { 'Content-Type': 'application/json' })
      res.end(next.text ?? JSON.stringify(next.json))
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${server.address().port}`
})

after(() => server.close())

beforeEach(() => {
  requests = []
  answers = []
})

async function cli(args, env = {}, io = {}) {
  const out = []
  const err = []
  const code = await run(
    args,
    { MOBILEBOOST_API_KEY: 'mb_live_test_secret', MOBILEBOOST_API_URL: base, ...env },
    { out: (text) => out.push(text), err: (text) => err.push(text), sleep: async () => {}, ...io },
  )
  const stdout = out.join('\n')
  let json = null
  try {
    json = JSON.parse(stdout)
  } catch {
    // Help and the instructions are not JSON.
  }
  return { code, stdout, stderr: err.join('\n'), json }
}

const jsonOf = (request) => JSON.parse(request.body.toString('utf8'))

test('start sends the brief and says what to do next', async () => {
  answers.push({ status: 201, json: { featureTestId: 'ft1', status: 'queued', reportUrl: 'https://x/reports/ft1' } })
  const result = await cli([
    'feature-test', 'start', '--description', 'Kit search ignores case',
    '--test-plan', '1. Search drill', '--upload-id', 'up1', '--platform', 'Android',
    '--minutes', '20', '--virtual', '--offline', '--tunnel', 'laptop',
    '--launch-param', 'skipOnboarding=true', '--device', 'Pixel 9', '--os-version', '15.0',
  ])
  assert.equal(result.code, EXIT.ok)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].method, 'POST')
  assert.equal(requests[0].url, '/feature-tests')
  assert.equal(requests[0].auth, 'Bearer mb_live_test_secret')
  assert.deepEqual(jsonOf(requests[0]), {
    description: 'Kit search ignores case',
    testPlan: '1. Search drill',
    minutes: 20,
    launchParams: [{ name: 'skipOnboarding', value: 'true', platforms: ['android'] }],
    platform: 'android',
    usePhysicalDevice: false,
    device: { device: 'Pixel 9', osVersion: '15.0' },
    tunnelName: 'laptop',
    networkConditions: { offline: true },
    uploadId: 'up1',
  })
  assert.equal(result.json.featureTestId, 'ft1')
  assert.match(result.json.nextStep, /mobileboost feature-test wait ft1/)
})

test('start uploads a build file first and tests that build', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'mb-cli-'))
  const apk = join(folder, 'app-debug.apk')
  await writeFile(apk, 'apk-bytes')
  answers.push({ status: 201, json: { uploadId: 'up7', fileName: 'app-debug.apk' } })
  answers.push({ status: 201, json: { featureTestId: 'ft2', status: 'queued' } })
  const result = await cli(['feature-test', 'start', '--description', 'x', '--build', apk])
  assert.equal(result.code, EXIT.ok)
  assert.equal(requests[0].url, '/feature-tests/builds')
  assert.match(requests[0].type, /^multipart\/form-data/)
  const sent = requests[0].body.toString('utf8')
  assert.match(sent, /name="build"; filename="app-debug.apk"/)
  assert.match(sent, /apk-bytes/)
  assert.deepEqual(jsonOf(requests[1]), { description: 'x', uploadId: 'up7' })
})

test('a description can come from a file', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'mb-cli-'))
  const brief = join(folder, 'brief.md')
  await writeFile(brief, 'A long brief\nwith "quotes"\n')
  answers.push({ status: 201, json: { featureTestId: 'ft3', status: 'queued' } })
  await cli(['feature-test', 'start', '--description', `@${brief}`])
  assert.equal(jsonOf(requests[0]).description, 'A long brief\nwith "quotes"')
})

test('start refuses bad input before it calls the API', async () => {
  for (const args of [
    ['feature-test', 'start'],
    ['feature-test', 'start', '--description', 'x', '--platform', 'windows'],
    ['feature-test', 'start', '--description', 'x', '--upload-id', 'a', '--bundle-id', 'b'],
    ['feature-test', 'start', '--description', 'x', '--physical', '--virtual'],
    ['feature-test', 'start', '--description', 'x', '--device', 'Pixel 9'],
    ['feature-test', 'start', '--description', 'x', '--launch-param', 'novalue'],
    ['feature-test', 'start', '--description', 'x', '--nonsense'],
    ['feature-test', 'start', '--description', 'x', '--build', 'does-not-exist.apk'],
  ]) {
    const result = await cli(args)
    assert.equal(result.code, EXIT.usage, args.join(' '))
    assert.notEqual(result.stderr, '')
  }
  assert.equal(requests.length, 0)
})

test('without a key nothing is sent and the message says where to get one', async () => {
  const result = await cli(['feature-test', 'list'], { MOBILEBOOST_API_KEY: '' })
  assert.equal(result.code, EXIT.usage)
  assert.match(result.stderr, /MOBILEBOOST_API_KEY is not set/)
  assert.equal(requests.length, 0)
})

test('the key never appears in what is printed', async () => {
  answers.push({ status: 401, json: { detail: 'Invalid or revoked API key' } })
  const result = await cli(['feature-test', 'status', 'ft1'])
  assert.equal(result.code, EXIT.usage)
  assert.equal(result.json.status, 401)
  assert.equal(result.json.error, 'Invalid or revoked API key')
  assert.doesNotMatch(result.stdout + result.stderr, /mb_live_test_secret/)
})

test('wait polls until the test is finished and exits with its verdict', async () => {
  answers.push({ json: { featureTestId: 'ft1', status: 'waiting_for_device' } })
  answers.push({ json: { featureTestId: 'ft1', status: 'testing' } })
  answers.push({ json: { featureTestId: 'ft1', status: 'completed', verdict: 'failed', bugs: [{ title: 'b' }], reportUrl: 'https://x/reports/ft1' } })
  const result = await cli(['feature-test', 'wait', 'ft1', '--timeout', '300'])
  assert.equal(result.code, EXIT.failed)
  assert.equal(requests.length, 3)
  assert.equal(requests[0].url, '/feature-tests/ft1?waitSeconds=40')
  assert.match(result.json.nextStep, /feature-test retry ft1 --build/)
})

test('wait stops at a question and says how to answer it', async () => {
  answers.push({ json: { featureTestId: 'ft1', status: 'waiting_for_answer', openQuestions: [{ questionId: 'q1', question: 'Which account?' }] } })
  const result = await cli(['feature-test', 'wait', 'ft1'])
  assert.equal(result.code, EXIT.needsAnswer)
  assert.match(result.json.nextStep, /feature-test answer ft1 <questionId>/)
  assert.match(result.json.nextStep, /Never guess/)
})

test('wait gives up at its timeout and says to call it again', async () => {
  answers.push({ json: { featureTestId: 'ft1', status: 'testing' } })
  const result = await cli(['feature-test', 'wait', 'ft1', '--timeout', '0'])
  assert.equal(result.code, EXIT.stillRunning)
  assert.equal(requests[0].url, '/feature-tests/ft1?waitSeconds=0')
  assert.match(result.json.nextStep, /feature-test wait ft1/)
})

test('answer, retry, cancel, status and list reach their routes', async () => {
  answers.push({ json: { featureTestId: 'ft1', status: 'testing', answered: 'q1' } })
  answers.push({ status: 201, json: { featureTestId: 'ft9', retryOf: 'ft1', status: 'queued' } })
  answers.push({ json: { status: 'cancelled' } })
  answers.push({ json: { featureTestId: 'ft1', status: 'testing' } })
  answers.push({ json: { featureTests: [], usage: { tests: 3 } } })
  assert.equal((await cli(['feature-test', 'answer', 'ft1', 'q1', 'Use the demo account'])).code, EXIT.ok)
  const retried = await cli(['feature-test', 'retry', 'ft1', '--upload-id', 'up2', '--minutes', '10'])
  assert.equal(retried.json.retryOf, 'ft1')
  assert.equal((await cli(['feature-test', 'cancel', 'ft1'])).code, EXIT.ok)
  // A status read succeeds whatever the test is doing.
  assert.equal((await cli(['feature-test', 'status', 'ft1'])).code, EXIT.ok)
  assert.equal((await cli(['feature-test', 'list', '--limit', '5'])).json.usage.tests, 3)
  assert.deepEqual(
    requests.map((r) => `${r.method} ${r.url}`),
    [
      'POST /feature-tests/ft1/answers',
      'POST /feature-tests/ft1/retry',
      'POST /feature-tests/ft1/cancel',
      'GET /feature-tests/ft1',
      'GET /feature-tests?limit=5',
    ],
  )
  assert.deepEqual(jsonOf(requests[0]), { questionId: 'q1', answer: 'Use the demo account' })
  assert.deepEqual(jsonOf(requests[1]), { minutes: 10, uploadId: 'up2' })
})

test('run starts a test and stays with it to the verdict', async () => {
  answers.push({ status: 201, json: { featureTestId: 'ft1', status: 'queued', reportUrl: 'r' } })
  answers.push({ json: { featureTestId: 'ft1', status: 'waiting_for_device' } })
  answers.push({
    json: { featureTestId: 'ft1', status: 'testing', device: 'Pixel 9 15.0', progress: { checksRecorded: 2 } },
  })
  answers.push({ json: { featureTestId: 'ft1', status: 'completed', verdict: 'passed' } })
  const result = await cli(['feature-test', 'run', '--description', 'Kit search'])
  assert.equal(result.code, EXIT.ok)
  assert.equal(result.json.verdict, 'passed')
  assert.deepEqual(
    requests.map((r) => `${r.method} ${r.url}`),
    [
      'POST /feature-tests',
      'GET /feature-tests/ft1?waitSeconds=40',
      'GET /feature-tests/ft1?waitSeconds=40',
      'GET /feature-tests/ft1?waitSeconds=40',
    ],
  )
  assert.match(result.stderr, /waiting_for_device/)
  assert.match(result.stderr, /testing on Pixel 9 15.0: 2 checks, 0 bugs so far/)
})

const ASKING = {
  featureTestId: 'ft1',
  status: 'waiting_for_answer',
  openQuestions: [{ questionId: 'q1', question: 'Which account?', reason: 'A sign-in screen' }],
}

test('a followed test asks its question on the terminal and goes on', async () => {
  answers.push({ json: ASKING })
  answers.push({ json: { featureTestId: 'ft1', status: 'testing', answered: 'q1' } })
  answers.push({ json: { featureTestId: 'ft1', status: 'completed', verdict: 'failed' } })
  const asked = []
  const result = await cli(['feature-test', 'wait', 'ft1', '--follow'], {}, {
    ask: async (prompt) => {
      asked.push(prompt)
      return ' The demo account  '
    },
  })
  assert.equal(result.code, EXIT.failed)
  assert.equal(asked.length, 1)
  assert.match(result.stderr, /The test agent asks \(q1\): Which account\?/)
  assert.match(result.stderr, /Why: A sign-in screen/)
  assert.deepEqual(jsonOf(requests[1]), { questionId: 'q1', answer: 'The demo account' })
})

test('without a terminal a followed test hands the question back', async () => {
  answers.push({ json: ASKING })
  const result = await cli(['feature-test', 'wait', 'ft1', '--follow'])
  assert.equal(result.code, EXIT.needsAnswer)
  assert.equal(requests.length, 1)
  assert.match(result.json.nextStep, /--follow/)
})

test('skipped questions do not stop a followed test, and are asked about once', async () => {
  answers.push({ json: ASKING })
  answers.push({ json: ASKING })
  answers.push({ json: { featureTestId: 'ft1', status: 'completed', verdict: 'inconclusive' } })
  const pauses = []
  const result = await cli(['feature-test', 'wait', 'ft1', '--follow', '--skip-questions'], {}, {
    ask: async () => assert.fail('must not ask'),
    sleep: async (ms) => pauses.push(ms),
  })
  assert.equal(result.code, EXIT.noVerdict)
  assert.equal(requests.length, 3)
  assert.equal(result.stderr.match(/Not answering q1/g).length, 1)
  assert.deepEqual(pauses, [10000])
})

test('an empty answer on the terminal skips that question', async () => {
  answers.push({ json: ASKING })
  answers.push({ json: ASKING })
  answers.push({ json: { featureTestId: 'ft1', status: 'completed', verdict: 'passed' } })
  let asked = 0
  const result = await cli(['feature-test', 'wait', 'ft1', '--follow'], {}, {
    ask: async () => {
      asked += 1
      return ''
    },
  })
  assert.equal(result.code, EXIT.ok)
  assert.equal(asked, 1)
  assert.equal(requests.filter((r) => r.method === 'POST').length, 0)
})

test('a refused request prints the reason as JSON and exits 2', async () => {
  answers.push({ status: 429, json: { detail: 'This organisation has used its 100 tests' } })
  const result = await cli(['feature-test', 'start', '--description', 'x'])
  assert.equal(result.code, EXIT.usage)
  assert.deepEqual(result.json, { error: 'This organisation has used its 100 tests', status: 429 })
})

test('a field the API refuses is named, not printed as raw JSON', async () => {
  answers.push({
    status: 422,
    json: {
      detail: [
        { type: 'extra_forbidden', loc: ['body', 'virtual'], msg: 'Extra inputs are not permitted' },
        { type: 'int_parsing', loc: ['body', 'minutes'], msg: 'Input should be a valid integer' },
      ],
    },
  })
  const result = await cli(['feature-test', 'start', '--description', 'x'])
  assert.equal(result.code, EXIT.usage)
  assert.deepEqual(result.json, {
    error: 'virtual: is not a field of this request; minutes: Input should be a valid integer',
    status: 422,
  })
})

test('a server that cannot be reached is an error, not a crash', async () => {
  const result = await cli(['feature-test', 'list'], { MOBILEBOOST_API_URL: 'http://127.0.0.1:9' })
  assert.equal(result.code, EXIT.usage)
  assert.match(result.json.error, /Could not reach/)
})

test('exit codes follow the state of the test', () => {
  assert.equal(exitCodeFor({ status: 'completed', verdict: 'passed' }), EXIT.ok)
  assert.equal(exitCodeFor({ status: 'completed', verdict: 'failed' }), EXIT.failed)
  assert.equal(exitCodeFor({ status: 'completed', verdict: 'blocked' }), EXIT.noVerdict)
  assert.equal(exitCodeFor({ status: 'completed', verdict: 'inconclusive' }), EXIT.noVerdict)
  assert.equal(exitCodeFor({ status: 'incomplete' }), EXIT.noVerdict)
  assert.equal(exitCodeFor({ status: 'error' }), EXIT.noVerdict)
  assert.equal(exitCodeFor({ status: 'cancelled' }), EXIT.noVerdict)
  assert.equal(exitCodeFor({ status: 'waiting_for_answer' }), EXIT.needsAnswer)
  for (const status of ['queued', 'waiting_for_device', 'testing', 'finishing']) {
    assert.equal(exitCodeFor({ status }), EXIT.stillRunning)
  }
})

test('every state has a next step that names no MCP tool', () => {
  const views = [
    { status: 'completed', verdict: 'passed' },
    { status: 'completed', verdict: 'failed' },
    { status: 'completed', verdict: 'blocked' },
    { status: 'completed', verdict: 'inconclusive', questions: ['Which account?'] },
    { status: 'incomplete' },
    { status: 'error' },
    { status: 'cancelled' },
    { status: 'waiting_for_answer' },
    { status: 'testing' },
  ]
  for (const view of views) {
    const hint = nextStep({ featureTestId: 'ft1', ...view })
    assert.ok(hint.length > 0)
    assert.doesNotMatch(hint, /platform_/)
    assert.doesNotMatch(hint, /—/)
  }
})

test('the skill is shipped, installable and printable as plain instructions', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'mb-cli-'))
  const installed = await cli(['skill', 'install', '--dir', folder])
  assert.equal(installed.code, EXIT.ok)
  const skill = await readFile(installed.json.installed, 'utf8')
  assert.match(skill, /^---\nname: mobileboost-feature-test\n/)
  assert.doesNotMatch(skill, /—/)
  const printed = await cli(['agent-instructions'])
  assert.equal(printed.code, EXIT.ok)
  assert.match(printed.stdout, /^# Testing app changes with MobileBoost/)
  assert.equal(printed.stdout, instructionsFrom(skill).trimEnd())
  assert.equal(requests.length, 0)
})

test('help lists every command and an unknown one is refused', async () => {
  const help = await cli(['--help'])
  assert.equal(help.code, EXIT.ok)
  for (const command of ['start', 'wait', 'status', 'answer', 'retry', 'cancel', 'list', 'build upload', 'skill install']) {
    assert.match(help.stdout, new RegExp(command))
  }
  assert.equal((await cli(['deploy'])).code, EXIT.usage)
  assert.equal((await cli(['feature-test', 'explode'])).code, EXIT.usage)
  assert.equal((await cli(['--version'])).stdout, '0.1.0')
})

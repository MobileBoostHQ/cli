#!/usr/bin/env node
import { run } from '../src/cli.mjs'

const code = await run(process.argv.slice(2), process.env, {
  out: (text) => process.stdout.write(text + '\n'),
  err: (text) => process.stderr.write(text + '\n'),
})
process.exitCode = code

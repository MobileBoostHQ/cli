#!/usr/bin/env node
import { createInterface } from 'node:readline/promises'

import { run } from '../src/cli.mjs'

const io = {
  out: (text) => process.stdout.write(text + '\n'),
  err: (text) => process.stderr.write(text + '\n'),
}
// Only a person at a terminal can be asked the test agent's questions.
if (process.stdin.isTTY && process.stderr.isTTY) {
  io.ask = async (prompt) => {
    const lines = createInterface({ input: process.stdin, output: process.stderr })
    try {
      return await lines.question(prompt)
    } finally {
      lines.close()
    }
  }
}
process.exitCode = await run(process.argv.slice(2), process.env, io)

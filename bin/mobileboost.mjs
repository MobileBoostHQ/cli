#!/usr/bin/env node
import { createInterface } from 'node:readline/promises'

import { run } from '../src/cli.mjs'

const io = {
  out: (text) => process.stdout.write(text + '\n'),
  err: (text) => process.stderr.write(text + '\n'),
}
// Only a person at a terminal can be asked the test agent's questions.
if (process.stdin.isTTY && process.stderr.isTTY) {
  io.ask = (prompt) =>
    new Promise((resolve) => {
      const lines = createInterface({ input: process.stdin, output: process.stderr })
      let answered = false
      // Ctrl+D ends the input without an answer: that skips the question.
      lines.once('close', () => {
        if (!answered) resolve('')
      })
      lines.question(prompt).then(
        (answer) => {
          answered = true
          lines.close()
          resolve(answer)
        },
        () => resolve(''),
      )
    })
}
process.exitCode = await run(process.argv.slice(2), process.env, io)

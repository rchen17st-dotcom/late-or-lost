#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
import { resolve } from 'node:path'
import { checkAll, checkLocal, inspect, replay } from '../src/evidence.mjs'

const [mode, ...args] = process.argv.slice(2)
const usage = [
  'node scripts/late.mjs inspect TRACE.json [NEW_PRIVATE_DIR]',
  'node scripts/late.mjs check TRACE.json SAVED_PRIVATE_DIR',
  'node scripts/late.mjs verify',
  'node scripts/late.mjs replay',
  'node scripts/late.mjs export NEW_EXAMPLE_DIR'
].join('\n')

async function run() {
  if (mode === 'inspect' && [1,2].includes(args.length)) {
    return inspect(args[0], args.length === 2 ? resolve(args[1]) : undefined)
  }
  if (mode === 'check' && args.length === 2) return checkLocal(args[0], args[1])
  if (mode === 'verify' && !args.length) {
    const entries = Object.values(await checkAll())
    return {ok:true, verified:entries.map(e => e.code), integrity:'record-and-replay'}
  }
  if ((mode === 'replay' && !args.length) || (mode === 'export' && args.length === 1)) {
    const {pin, links} = await replay(args.length ? resolve(args[0]) : undefined)
    return {ok:true, pin, retrieved:Object.keys(links)}
  }
  throw new Error(usage)
}

try {
  console.log(JSON.stringify(await run(), null, 2))
} catch (error) {
  const message = error.code === 'EEXIST' ? 'Choose a new output directory. Nothing will be overwritten.'
    : error.code === 'ERR_ASSERTION' ? 'Evidence mismatch. ' + error.message.split('\n')[0].slice(0,135)
    : error.status != null ? 'A local Knolo command failed. Check installation, image and receipt.'
    : error.message
  console.error(message)
  process.exitCode = 1
}

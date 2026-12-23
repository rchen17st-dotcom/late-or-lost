// SPDX-License-Identifier: Apache-2.0
// Rebuild the offline reader from the same checked-in engine, cases and links.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { codes, parse, root } from '../src/knolo.mjs'

const read = file => readFileSync(join(root, file), 'utf8').replaceAll('\r\n', '\n')
const pin = parse(join(root, 'proof', 'pin.json'))
const links = parse(join(root, 'proof', 'links.json'))
const data = fn => JSON.stringify(Object.fromEntries(codes.map(k => [k, fn(k)]))).replaceAll('<', '\\u003c')
const cases = data(k => parse(join(root, 'cases', k + '.json')))
const guides = data(k => ({
  text:read('handbook/' + k + '.md'),
  receiptId:links[k].receiptId, bundleSha256:links[k].bundleSha256,
  objectId:links[k].objectId, stateRoot:pin.stateRoot, pin:pin.sha256
}))
const engine = read('src/clocks.mjs').replace(/^export /gm, '')
assert(!/<\/script/i.test(engine))
const parts = { ENGINE:engine, CASES:cases, GUIDES:guides }
const template = read('web/review.template.html')
const used = []
const result = template.replace(/\/\*([A-Z]+)\*\//g, (_, name) => {
  assert(Object.hasOwn(parts, name))
  used.push(name)
  return parts[name]
})
assert.deepEqual(used.sort(), Object.keys(parts).sort())
if (process.argv[2] === '--check') {
  assert(read('review.html') === result, 'Stale review.html. Run npm run view and check the updated file.')
} else if (process.argv.length === 2) {
  writeFileSync(join(root, 'review.html'), result)
} else {
  throw new Error('Usage: node scripts/view.mjs [--check]')
}

// SPDX-License-Identifier: Apache-2.0
import test from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join, relative } from 'node:path'
import { checkLocal, inspect, linkCase, proof, readTrace } from '../src/evidence.mjs'
import { parse, root, stored, temporary, verify } from '../src/knolo.mjs'

const fresh = join(root, 'cases', 'fresh.json')
const pack = stored(proof)
const older = join(proof, 'older', 'receipt.json')

test('a verified receipt for the opposite scenario fails the case link', () => temporary(dir => {
  const checks = verify(dir, older, pack)
  assert.equal(checks.check.ok, true)
  const receipt = {bundle:parse(older), ...checks}
  assert.equal(linkCase(readTrace(join(root, 'cases', 'older.json')), pack, receipt).counts.atRisk, 0)
  assert.throws(() => linkCase(readTrace(fresh), pack, receipt), /another question/)
}))

test('a different or absent pack fails the local verification command', () => temporary(dir => {
  const bad = {...pack, image:join(dir, 'other.v5')}
  assert.throws(() => verify(dir, older, bad))
  writeFileSync(bad.image, readFileSync(pack.image).subarray(0, -200))
  assert.throws(() => verify(dir, older, bad))
}))

test('a changed trace with the same counts and guide cannot reuse its local link', () =>
  temporary(async dir => {
    const out = join(dir, 'fresh receipt')
    const file = join(dir, 'shifted.json')
    const report = await inspect(fresh, out)
    assert.equal(report.counts.atRisk, 176)
    assert.equal((await checkLocal(fresh, out)).ok, true)
    assert.equal((await checkLocal(fresh, relative(process.cwd(), out))).ok, true)
    const changed = parse(fresh)
    changed.clouds[4].rxNs += 6000
    writeFileSync(file, JSON.stringify(changed))
    assert.deepEqual(readTrace(file).result.counts, report.counts)
    await assert.rejects(checkLocal(file, out), /differs from the saved link/)
    const old = readFileSync(join(out, 'receipt.json'))
    await assert.rejects(inspect(file, out), {code:'EEXIST'})
    assert.deepEqual(readFileSync(join(out, 'receipt.json')), old)
  }))

test('a malformed summary leaves no output', () => temporary(async dir => {
  const file = join(dir, 'bad.json')
  const output = join(dir, 'unused')
  writeFileSync(file, '{')
  await assert.rejects(inspect(file, output), /UTF-8 JSON/)
  assert(!existsSync(output))
  copyFileSync(fresh, file)
  const data = parse(file)
  data.clouds[0].pointPayload = [1]
  writeFileSync(file, JSON.stringify(data))
  await assert.rejects(inspect(file, output), /Cloud 1/)
  assert(!existsSync(output))
}))

test('the MCP receipt for a private observation contains only a fixed guide query', () =>
  temporary(async dir => {
    const data = parse(fresh)
    data.clouds[0].rxNs = 0
    data.clouds[2].rxNs = 200123456
    const file = join(dir, 'unique-test-bag.json')
    writeFileSync(file, JSON.stringify(data))
    const out = join(dir, 'local')
    const response = await inspect(file, out)
    const bundle = readFileSync(join(out, 'receipt.json'), 'utf8')
    assert(!bundle.includes('200123456') && !bundle.includes('unique-test-bag'))
    assert(!bundle.includes(response.traceSha256))
    assert.equal(JSON.parse(bundle).receipt.query, 'backward headers fresh returns')
    assert.equal(JSON.parse(bundle).receipt.caller, undefined)
  }))

// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { examine, SCHEMA } from '../src/clocks.mjs'

const sample = name => JSON.parse(readFileSync(new URL('../cases/' + name + '.json', import.meta.url)))
const pair = (a, b) => ({ schema: SCHEMA, clouds: [a, b] })
const anchor = {rxNs:0, stampNs:10, firstNs:10, lastNs:14, n:5, fresh:5}

for (const [name, regressed, withFresh, atRisk, noAdvance] of [
  ['fresh', 2, 2, 176, 0], ['older', 2, 0, 0, 0], ['mixed', 2, 1, 80, 0],
  ['plateau', 0, 0, 0, 1], ['ordered', 0, 0, 0, 0], ['single', 0, 0, 0, 0]
]) {
  test(name + ' matches the expected counts', () => {
    const raw = sample(name)
    const before = structuredClone(raw)
    const result = examine(raw)
    assert.equal(result.code, name)
    const c = result.counts
    assert.deepEqual([c.regressed, c.withFresh, c.atRisk, c.noAdvance],
      [regressed, withFresh, atRisk, noAdvance])
    assert.deepEqual(raw, before)
  })
}

test('the header-only observation is identical across three different conclusions', () => {
  const header = name => sample(name).clouds.map(({rxNs, stampNs, n}) => [rxNs, stampNs, n])
  assert.deepEqual(header('fresh'), header('older'))
  assert.deepEqual(header('fresh'), header('mixed'))
})

test('a rejected message still sets the raw point high, and the header high does not fall', () => {
  const input = pair(anchor, {rxNs: 1, stampNs: 4, firstNs: 19, lastNs: 32, n: 3, fresh: 3})
  input.clouds.push({rxNs: 2, stampNs: 9, firstNs: 16, lastNs: 31, n: 3, fresh: 0})
  const r = examine(input)
  assert.deepEqual(r.marks.map(m => m.tag), ['start', 'fresh', 'older'])
  assert.equal(r.counts.maxRetreatNs, 6)
  assert.equal(r.marks[2].priorPoint, 32)
  assert.equal(r.marks[2].priorHeader, 10)
})

test('time ties pass the header rule and never establish a fresh sample', () => {
  const r = examine(pair(anchor, {...anchor, fresh:0}))
  assert.deepEqual([r.code, r.counts.tiedHeaders, r.counts.regressed], ['plateau', 1, 0])
})

test('zero and negative times have the same semantics as positive ones', () => {
  const raw = sample('fresh')
  const shift = 4_000_000_000_000
  for (const row of raw.clouds) for (const k of ['firstNs','lastNs','stampNs']) row[k] -= shift
  assert.deepEqual(examine(raw).counts, examine(sample('fresh')).counts)
})

test('inconsistent or non-private inputs fail before advice is selected', () => {
  const bad = [null, [], {}, {...sample('single'), extra: true}, {schema: SCHEMA, clouds: []}]
  for (const item of bad) assert.throws(() => examine(item))
  const edits = [{stampNs: null}, {firstNs: -1e14}, {lastNs: 1e20}, {n: 1}, {rxNs: -1},
    {n: 0}, {fresh: -1}, {fresh: 5}, {fresh: 1}, {fresh: 0.5}, {firstNs: 15},
    {lastNs:15, fresh:0}, {lastNs:15, fresh:5}, {firstNs:16, lastNs:17, fresh:3},
    {frame_id:'extra field'}, {n: Number.MAX_SAFE_INTEGER}]
  for (const edit of edits) {
    assert.throws(() => examine(pair(anchor, {...anchor, fresh:0, ...edit})), /Cloud 2/)
  }
  assert.throws(() => examine(pair({...anchor, fresh:4},anchor)), /Cloud 1/)
})

// Generate raw observations and compare with a slower definition based on the
// flattened prior history. Inputs include late arrivals, ties and sparse samples.
test('100 generated streams agree with a literal history scan', () => {
  let seed = 173
  const rand = n => ((seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) >>> 8) % n
  for (let s = 0; s < 100; s++) {
    const stamps = [], prior = [], clouds = []
    let atRisk = 0, regressed = 0, discarded = 0
    for (let i = 0; i < 24; i++) {
      const stampNs = i*5 - rand(19)
      const points = Array.from({length: 1+rand(13)}, () => i*3 + rand(35))
      const fresh = points.filter(t => prior.every(p => t > p)).length
      if (stamps.some(t => t > stampNs)) {
        regressed++
        discarded += points.length
        atRisk += fresh
      }
      stamps.push(stampNs)
      prior.push(...points)
      clouds.push({rxNs: i, stampNs, firstNs:Math.min(...points), lastNs:Math.max(...points),
        n:points.length, fresh})
    }
    const c = examine({ schema: SCHEMA, clouds }).counts
    assert.deepEqual([c.atRisk, c.regressed, c.discarded], [atRisk, regressed, discarded])
  }
})

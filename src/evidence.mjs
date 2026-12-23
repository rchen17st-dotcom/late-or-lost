// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict'
import { copyFileSync, constants, lstatSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { TextDecoder } from 'node:util'
import { examine, MAX_BYTES } from './clocks.mjs'
import { build, codes, hash, parse, retrieve, root, stored, temporary, verify, write } from './knolo.mjs'

export const proof = join(root, 'proof')

export function readTrace(path) {
  let raw, trace
  try {
    const stat = lstatSync(path)
    if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error()
    raw = readFileSync(path)
    if (raw.length > MAX_BYTES) throw new Error()
    trace = JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(raw))
  } catch {
    throw new Error('Use a regular UTF-8 JSON trace file up to 16 MiB. See docs/adapter.md.')
  }
  return {trace, traceSha256:hash(raw), result:examine(trace)}
}

function examples() {
  return Object.fromEntries(codes.map(code => {
    const row = readTrace(join(root, 'cases', code + '.json'))
    assert.equal(row.result.code, code, 'Unexpected classification in ' + code)
    return [code, row]
  }))
}

// A valid receipt can concern a different question. This application-level
// check runs AFTER Knolo verifies and cites the bundle. It binds the selected
// rule, allowed result, cited range and the exact observed case in a manifest.
export function linkCase(data, pack, {bundle, check, cite}) {
  const {traceSha256, result} = data
  const {code, query, counts} = result
  const {id, full} = pack.pages[code]
  const r = bundle.receipt
  assert.equal(r.query, query, 'The receipt answers another question')
  assert.equal(r.receiptId, check.receiptId)
  assert.deepEqual(bundle.policy, pack.policy)
  assert.deepEqual(bundle.redacted, {caller:true})
  assert(!Object.hasOwn(r, 'caller') && !Object.hasOwn(r, 'recordDigest'))
  assert.equal(r.imageId, 'files')
  assert.equal(r.match, 'all')
  assert.equal(r.hitCount, 1)
  const expected = [{objectId:id, kind:'chunk'}]
  assert.deepEqual(r.queryResult.plan.textQuery, {
    mode:'all', terms:query.split(' ').map(text => ({text, phrase:false})), rank:'relevance'
  })
  assert.deepEqual(r.queryResult.hits, expected, 'Expected the specific guide selected by the clock check')
  assert.deepEqual(r.authorization.allowedHits, expected)
  assert.deepEqual(r.returned, [{objectId:id, start:0, end:Buffer.byteLength(full)}])
  return {
    code, traceSha256, counts, query, objectId:id,
    receiptId:check.receiptId, bundleSha256:cite.bundleSha256
  }
}

export async function checkAll(dir = proof) {
  return temporary(async scratch => {
    const pack = stored(dir)
    const cases = examples()
    const manifest = {}
    for (const code of codes) {
      const folder = join(dir, code)
      const file = join(folder, 'receipt.json')
      const verified = verify(scratch, file, pack)
      assert.deepEqual(verified.check, parse(join(folder, 'verify.json')))
      assert.deepEqual(verified.cite, parse(join(folder, 'cite.json')))
      manifest[code] = linkCase(cases[code], pack, {bundle:parse(file), ...verified})
    }
    assert.deepEqual(manifest, parse(join(dir, 'links.json')), 'The examples and evidence disagree')
    return manifest
  })
}

// Publication is limited to the built-in, invented examples. This path has
// no argument for a real trace, an arbitrary folder of documents or a user ID.
export async function replay(destination) {
  return temporary(async scratch => {
    const pack = build(scratch)
    if (!destination) {
      const reference = stored(proof)
      assert.deepEqual(pack.pin, reference.pin, 'Rebuilt guide is different from the shipped one')
      assert.deepEqual(pack.policy, reference.policy)
    }
    const cases = examples()
    const records = await retrieve(scratch, pack, codes)
    const links = Object.fromEntries(codes.map(code =>
      [code, linkCase(cases[code], pack, records[code])]))
    if (destination) {
      mkdirSync(destination)
      copyFileSync(pack.image, join(destination, 'handbook.v5'), constants.COPYFILE_EXCL)
      write(join(destination, 'pin.json'), pack.pin)
      write(join(destination, 'policy.json'), pack.policy)
      for (const code of codes) {
        const target = join(destination, code)
        mkdirSync(target)
        copyFileSync(records[code].file, join(target, 'receipt.json'), constants.COPYFILE_EXCL)
        write(join(target, 'verify.json'), records[code].check)
        write(join(target, 'cite.json'), records[code].cite)
      }
      write(join(destination, 'links.json'), links)
      await checkAll(destination)
    }
    return {pin:pack.pin, links}
  })
}

export async function inspect(path, output) {
  const input = readTrace(path)
  const { code, title } = input.result
  return temporary(async scratch => {
    const pack = stored(proof)
    // The trace stays outside the MCP exchange. Only a fixed handbook query
    // selected from the observed category is sent over local stdio.
    const records = await retrieve(scratch, pack, [code])
    const record = records[code]
    const link = linkCase(input, pack, record)
    if (output) {
      mkdirSync(output, {mode:0o700})
      copyFileSync(record.file, join(output, 'receipt.json'), constants.COPYFILE_EXCL)
      write(join(output, 'verify.json'), record.check)
      write(join(output, 'cite.json'), record.cite)
      write(join(output, 'link.json'), link)
    }
    return {
      title, ...link, guide:pack.pages[code].text.trim(),
      verified:record.check.integrity, citation:record.cite,
      scope:'The receipt verifies retrieval of the guide. The local trace and conclusion are separate.'
    }
  })
}

export async function checkLocal(path, folder) {
  const data = readTrace(path)
  return temporary(async dir => {
    const pack = stored(proof)
    const file = join(folder, 'receipt.json')
    const pair = verify(dir, file, pack)
    const link = linkCase(data, pack, {bundle:parse(file), ...pair})
    assert.deepEqual(link, parse(join(folder, 'link.json')), 'Trace or receipt differs from the saved link')
    assert.deepEqual(pair.check, parse(join(folder, 'verify.json')))
    assert.deepEqual(pair.cite, parse(join(folder, 'cite.json')))
    return {ok:true, code:link.code, receiptId:link.receiptId, integrity:pair.check.integrity}
  })
}

// SPDX-License-Identifier: Apache-2.0
// Local stdio only. All absolute mount paths and caller audit data are temporary.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { checkKnowledgePublishV5, mountKnowledgeImageV5 } from '@knolo/core'
import { rules } from './clocks.mjs'

export const root = dirname(dirname(fileURLToPath(import.meta.url)))
export const codes = Object.keys(rules)
export const hash = bytes => createHash('sha256').update(bytes).digest('hex')
export const parse = file => JSON.parse(readFileSync(file, 'utf8'))
export const write = (file, value) =>
  writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' })

const bin = (pkg, name) => join(root, 'node_modules', '@knolo', pkg, 'bin', name + '.mjs')
const cli = bin('cli', 'knolo')
const agent = 'late-or-lost'

export async function temporary(job) {
  const dir = mkdtempSync(join(tmpdir(), 'late-or-lost-'))
  try { return await job(dir) }
  finally { rmSync(dir, {recursive:true, force:true}) }
}

function options(dir) {
  const env = { HOME:dir, USERPROFILE:dir, TMPDIR:dir, TMP:dir, TEMP:dir,
    GROK_HOME:join(dir, 'empty'), PATH:dirname(process.execPath), NO_COLOR:'1' }
  if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot
  return {cwd:dir, env, windowsHide:true}
}

export function command(dir, ...args) {
  const bytes = execFileSync(process.execPath, args, { ...options(dir),
    timeout:30_000, stdio:['ignore', 'pipe', 'pipe'], encoding:'utf8' })
  return JSON.parse(bytes)
}

function page(code) {
  assert(codes.includes(code))
  const file = join(root, 'handbook', code + '.md')
  const stat = lstatSync(file)
  assert(stat.isFile() && stat.size < 8192, 'Expected a short regular guide')
  return readFileSync(file, 'utf8').replaceAll('\r\n', '\n')
}

export function build(dir) {
  // Copy six named text files only. Even a bag placed beside them stays outside.
  const input = join(dir, 'handbook')
  const output = join(dir, 'box')
  mkdirSync(input)
  for (const code of codes) writeFileSync(join(input, code + '.md'), page(code), {flag:'wx'})
  const config = join(dir, 'box.json')
  write(config, {
    grokHome:join(dir, 'empty'), output, agents:[agent], agentId:agent,
    scopes:{ files:{roots:[input]}, skills:{roots:[]}, transcripts:{roots:[]}, memory:{roots:[]} }
  })
  const status = command(dir, bin('box', 'knolo-box'), 'build', '--config', config)
  assert.equal(status.length, 1)
  assert.equal(status[0].id, 'files')
  assert.equal(status[0].pinMatches, true)
  const image = join(output, 'files.v5')
  const {sha256, stateRoot} = parse(join(output, 'pins.json')).scopes.files
  const verified = command(dir, cli, 'verify', image)
  assert(verified.verified && verified.stateRoot === stateRoot)
  return readPack(image, {sha256, stateRoot}, parse(join(output, 'policy.json')))
}

export function readPack(image, pin, policy) {
  image = resolve(image)
  const bytes = readFileSync(image)
  assert.equal(hash(bytes), pin.sha256, 'Image differs from pin')
  const result = checkKnowledgePublishV5(bytes, {license:'Apache-2.0'})
  assert(result.ok && result.verified && !result.findings.length, 'Local preflight failed')
  assert.deepEqual(result.scopes, ['files'])
  const mounted = mountKnowledgeImageV5(bytes)
  assert.equal(mounted.stateRoot, pin.stateRoot)
  assert.equal(mounted.objects.length, codes.length, 'Expect one chunk per guide')
  const pages = {}
  for (const code of codes) {
    const source = 'handbook/' + code + '.md'
    const objects = mounted.objects.filter(o => o.kind === 'chunk' && o.meta.path === source)
    assert.equal(objects.length, 1, 'Expected a unique chunk for ' + source)
    const item = objects[0]
    const full = Buffer.from(item.bytes).toString('utf8')
    const text = page(code)
    assert.equal(full, 'source: ' + source + '\nlocator: lines 1-' + text.split('\n').length +
      '\n\n' + text.trim(), 'Cited guide differs from source')
    pages[code] = {id:item.id, full, text}
  }
  return {image, pin, policy, pages}
}

export function stored(dir) {
  return readPack(join(dir, 'handbook.v5'), parse(join(dir, 'pin.json')), parse(join(dir, 'policy.json')))
}

export function verify(dir, file, pack) {
  // Resolve at the caller before the Knolo process switches to an empty directory.
  file = resolve(file)
  const check = command(dir, cli, 'receipt', 'verify', file, '--pack', pack.image)
  const cite = command(dir, cli, 'receipt', 'cite', file, '--pack', pack.image)
  assert(check.ok && check.decision === 'allow' && check.integrity === 'record-and-replay')
  assert.equal(check.redactedCaller, true)
  assert.equal(check.byteSha256, pack.pin.sha256)
  assert.equal(check.stateRoot, pack.pin.stateRoot)
  assert.equal(cite.bundleSha256, 'sha256-' + hash(readFileSync(file)))
  assert.equal(cite.pack.stateRoot, pack.pin.stateRoot)
  assert.equal(cite.pack.byteSha256, pack.pin.sha256)
  return {check, cite}
}

// One request at a time on an owned subprocess. An absent reply, protocol error
// or overdue process fails the run, including when the search returned no hits.
async function withServer(dir, config, run) {
  const child = spawn(process.execPath, [bin('mcp', 'knolo-mcp'), '--config', config], {
    ...options(dir), stdio:['pipe','pipe','pipe']
  })
  child.stderr.resume()
  let ioError
  child.stdin.on('error', e => { ioError = e })
  child.on('error', e => { ioError = e })
  const exit = new Promise(resolve => child.once('close', resolve))
  const timer = setTimeout(() => child.kill('SIGKILL'), 90_000)
  const lines = createInterface({ input:child.stdout })[Symbol.asyncIterator]()
  let nextId = 0
  const send = data => child.stdin.write(JSON.stringify({jsonrpc:'2.0', ...data}) + '\n')
  async function request(method, params) {
    const id = ++nextId
    send({ id, method, params })
    for (;;) {
      const row = await lines.next()
      assert(!row.done, 'MCP closed before replying to ' + method)
      const message = JSON.parse(row.value)
      if (message.method && message.id === undefined) continue
      assert.equal(message.id, id)
      assert(!message.error && message.result, 'MCP failed ' + method)
      return message.result
    }
  }
  async function call(name, args) {
    const r = await request('tools/call', { name, arguments:args })
    assert(!r.isError && r.content?.[0]?.type === 'text', name + ' returned an error')
    return JSON.parse(r.content[0].text)
  }
  let result, status
  try {
    const hello = await request('initialize', {protocolVersion:'2025-11-25', capabilities:{},
      clientInfo:{name:agent, version:'1.0.0'}})
    assert.equal(hello.serverInfo.version, '0.2.4')
    send({method:'notifications/initialized'})
    result = await run(call)
  } finally {
    child.stdin.end()
    status = await exit
    clearTimeout(timer)
  }
  if (ioError) throw ioError
  assert.equal(status, 0, 'Unexpected MCP exit')
  return result
}

export async function retrieve(dir, pack, selected) {
  const config = join(dir, 'knolo-mcp.json')
  const policyPath = join(dir, 'policy.json')
  write(policyPath, pack.policy)
  write(config, {agentId:agent, auditDir:join(dir, 'audit'), mounts:[{
    id:'files', path:pack.image, ...pack.pin, policyPath, agents:[agent], principal:'box:reader'
  }]})
  const visits = await withServer(dir, config, async call => {
    const checked = await call('knolo_verify', {imageId:'files'})
    assert.equal(checked.results.length, 1)
    const v = checked.results[0]
    assert(v.valid && v.stateRoot === pack.pin.stateRoot && v.byteSha256 === pack.pin.sha256)
    const visits = []
    for (const code of selected) {
      const [query] = rules[code]
      const response = await call('knolo_search', {query, imageIds:['files']})
      assert.equal(response.hits.length, 1, 'Expected one result for ' + query)
      const [hit] = response.hits
      assert.equal(hit.objectId, pack.pages[code].id)
      assert.equal(hit.stateRoot, pack.pin.stateRoot)
      const article = await call('knolo_get', {
        imageId:'files', objectId:hit.objectId, stateRoot:hit.stateRoot
      })
      assert.equal(article.content, pack.pages[code].full)
      assert.equal(response.receipts.length, 1)
      const [receipt] = response.receipts
      assert.equal(receipt.match, 'all')
      assert.match(receipt.receiptId, /^qr_[0-9a-f]{24}$/)
      visits.push({ code, receipt })
    }
    return visits
  })
  const records = {}
  for (const {code, receipt} of visits) {
    const file = join(dir, code + '.receipt.json')
    const result = command(dir, cli, 'receipt', 'export', receipt.receiptId,
      '--config', config, '--redact', '--out', file)
    assert(result.ok && result.redactedCaller)
    const bundle = parse(file)
    assert.equal(bundle.receipt.queryResult.resultRoot, receipt.resultRoot)
    assert.equal(bundle.receipt.queryResult.planRoot, receipt.planRoot)
    records[code] = {file, bundle, ...verify(dir, file, pack)}
  }
  return records
}

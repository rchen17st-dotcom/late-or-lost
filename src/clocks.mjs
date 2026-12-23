// SPDX-License-Identifier: Apache-2.0
// The browser and CLI run this pure check. They receive no point payload.
export const SCHEMA = 'late-or-lost/trace-1'
export const MAX_ROWS = 100_000
export const MAX_BYTES = 16 * 1024 * 1024
export const rules = {
  fresh:   ['backward headers fresh returns', 'Newer points behind an older header'],
  older:   ['backward headers older ranges', 'Older headers and older point ranges'],
  mixed:   ['mixed backward outcomes', 'Two outcomes behind the same warning'],
  plateau: ['nondecreasing headers stalled ranges', 'The header passes, the point clock stalls'],
  ordered: ['advancing point ranges', 'Point time advances on every row'],
  single:  ['single cloud evidence', 'One cloud cannot show a regression']
}

function requireThat(ok, message) {
  if (!ok) throw new TypeError(message)
}

function fields(value, names) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === names.length && names.every(k => Object.hasOwn(value, k))
}

const keys = ['rxNs', 'stampNs', 'firstNs', 'lastNs', 'n', 'fresh']
const isInt = Number.isSafeInteger

export function examine(trace) {
  requireThat(fields(trace, ['schema', 'clouds']) && trace.schema === SCHEMA,
    'Expected a late-or-lost/trace-1 summary with only schema and clouds.')
  const rows = trace.clouds
  requireThat(Array.isArray(rows) && rows.length > 0 && rows.length <= MAX_ROWS,
    'Provide 1 to 100,000 clouds in recording order.')

  let highStamp = null, highPoint = null, lastRx = 0
  let total = 0, regressed = 0, withFresh = 0, atRisk = 0, discarded = 0
  let noAdvance = 0, tiedHeaders = 0, maxRetreatNs = 0
  const marks = []
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    const check = (ok, message) => requireThat(ok, 'Cloud ' + (i + 1) + ' — ' + message)
    check(fields(row, keys) && keys.every(k => isInt(row[k])), 'expected six safe integers.')
    const { rxNs, stampNs, firstNs, lastNs, n, fresh } = row
    check(i === 0 ? rxNs === 0 : rxNs >= lastRx, 'start at receipt time zero and preserve recording order.')
    check(n >= 1 && fresh >= 0 && fresh <= n && isInt(total + n), 'invalid point counts.')
    check(firstNs <= lastNs && (n !== 1 || firstNs === lastNs), 'impossible point range.')
    check(Math.max(Math.abs(firstNs - stampNs), Math.abs(lastNs - stampNs)) <= 60e9,
      'check units and epoch. Point times must be within 60 seconds of the header.')
    if (i === 0 || firstNs > highPoint) check(fresh === n, 'every point must be fresh here.')
    else if (lastNs <= highPoint) check(fresh === 0, 'no point exceeds the earlier maximum.')
    else check(fresh > 0 && fresh < n, 'the range crosses the earlier maximum.')

    const backward = i > 0 && stampNs < highStamp
    const stalled = i > 0 && lastNs <= highPoint
    const tag = i === 0 ? 'start' : backward
      ? (stalled ? 'older' : 'fresh') : (stalled ? 'plateau' : 'pass')
    marks.push({ tag, priorHeader: highStamp, priorPoint: highPoint })
    total += n
    if (backward) {
      const retreat = highStamp - stampNs
      check(isInt(retreat), 'header change exceeds the safe integer range.')
      maxRetreatNs = Math.max(maxRetreatNs, retreat)
      regressed++
      if (!stalled) withFresh++
      discarded += n
      atRisk += fresh
    } else if (stalled) noAdvance++
    if (stampNs === highStamp) tiedHeaders++
    // Reject strictly older headers. Compare sample time to ALL earlier raw
    // clouds, even the ones the hypothetical consumer would discard.
    if (!backward) highStamp = stampNs
    if (!stalled) highPoint = lastNs
    lastRx = rxNs
  }
  const code = rows.length < 2 ? 'single'
    : regressed === 0 ? (noAdvance > 0 ? 'plateau' : 'ordered')
    : withFresh === 0 ? 'older' : withFresh === regressed ? 'fresh' : 'mixed'
  const [query, title] = rules[code]
  return { code, query, title, marks, counts: {
    clouds: rows.length, total, regressed, withFresh, discarded, atRisk,
    noAdvance, tiedHeaders, maxRetreatNs
  }}
}

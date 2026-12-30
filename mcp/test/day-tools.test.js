import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest'
import { overrideDayTool } from '../src/day-tools.js'
import { _resetWriteWindow } from '../src/write-tools.js'
import { toolAllowed, TOOL_NEEDS } from '../src/server.js'

const SAT = '2027-01-02', MON = '2027-01-04'
const DOC = {
  unit: 'kg', workouts: [],
  routines: ['a', 'b', 'c'].map(id => ({ id, name: id.toUpperCase(), ex: [{ id: '0025', sets: 3, reps: 8 }] })),
  week: { 1: ['a'], 3: ['b'], 5: ['a'] },
  dayPlan: { '2027-01-10': 'c' },
}
function stub(change = {}) {
  const s = { doc: { ...structuredClone(DOC), ...change }, rev: 4, puts: [], race: null }
  const json = (status, body) => ({ ok: status < 300, status, json: async () => body })
  const fetchImpl = async (url, opts = {}) => {
    if (new URL(url).pathname === '/api/me') return json(200, { user: { id: 'u1' } })
    if (opts.method === 'PUT') {
      const b = JSON.parse(opts.body)
      s.puts.push(b)
      if (s.race) { s.doc = { ...s.doc, ...s.race }; s.race = null; s.rev++; return json(409, { state: s.doc, rev: s.rev }) }
      s.doc = b.state; s.rev++
      return json(200, { ok: true, rev: s.rev })
    }
    return json(200, { state: s.doc, rev: s.rev })
  }
  const o = { env: { OPENGYM_URL: 'http://127.0.0.1:3000', OPENGYM_TOKEN: 'tok.secret' }, fetchImpl }
  return { s, day: p => overrideDayTool.handler(p, o) }
}

beforeEach(() => {
  _resetWriteWindow(); vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.useFakeTimers({ now: new Date('2026-12-31T12:00:00'), toFake: ['Date'] })
})
afterEach(() => { vi.useRealTimers() })

describe('override_day', () => {
  test('one routine on a free day: only that date changes', async () => {
    const { s, day } = stub()
    const r = await day({ date: SAT, routine_ids: ['b'], expected_revision: 4 })
    expect(r).toEqual({
      saved: true, date: SAT, weekday: 'saturday',
      before: { routines: [], override: null },
      after: { routines: [{ id: 'b', name: 'B' }], override: ['b'] },
      revision: 5,
    })
    expect(s.doc).toEqual({ ...DOC, dayPlan: { ...DOC.dayPlan, [SAT]: 'b' } })
    expect(s.puts[0].baseRev).toBe(4)
  })

  test('several routines are kept in order, as the app stores a combined day', async () => {
    const { s, day } = stub()
    const r = await day({ date: SAT, routine_ids: ['b', 'a', 'b'] })
    expect(r.after).toEqual({ routines: [{ id: 'b', name: 'B' }, { id: 'a', name: 'A' }], override: ['b', 'a'] })
    expect(s.doc.dayPlan[SAT]).toBe('b')
    expect(s.doc.dayPlanIds).toEqual({ [SAT]: ['b', 'a'] })
    await day({ date: SAT, routine_ids: ['c'] })
    expect(s.doc.dayPlan[SAT]).toBe('c')
    expect(s.doc.dayPlanIds).toBeUndefined()
  })

  test('a rest day, then back to the weekly plan', async () => {
    const { s, day } = stub()
    const rest = await day({ date: MON, rest: true })
    expect(rest).toMatchObject({ before: { routines: [{ id: 'a' }], override: null }, after: { routines: [], override: 'rest' } })
    const back = await day({ date: MON, clear: true })
    expect(back).toMatchObject({ before: { routines: [], override: 'rest' }, after: { routines: [{ id: 'a' }], override: null } })
    expect(s.doc).toEqual(DOC)
  })

  test('picking what the weekly plan has anyway leaves no override, as in the app', async () => {
    const { s, day } = stub({ dayPlan: { [MON]: 'rest' } })
    expect((await day({ date: MON, routine_ids: ['a'] })).after).toEqual({ routines: [{ id: 'a', name: 'A' }], override: null })
    expect(s.doc.dayPlan).toEqual({})
  })

  test('a coach-week session picked for a date is pinned there', async () => {
    const { day } = stub({ week: {}, queue: { ids: ['a', 'b'], startsOn: '2026-12-31', planId: 'p1' } })
    const r = await day({ date: SAT, routine_ids: ['b'], dry_run: true })
    expect(r.would_save.after).toEqual({ routines: [{ id: 'b', name: 'B' }], override: ['b'] })
  })

  test('a dry run saves nothing and gives the revision', async () => {
    const { s, day } = stub()
    expect(await day({ date: SAT, routine_ids: ['b'], dry_run: true })).toMatchObject({ saved: false, dry_run: true, would_save: { after: { override: ['b'] } }, revision: 4 })
    expect(s.puts).toHaveLength(0)
  })

  test('none or two of the choices, or an unknown routine, saves nothing', async () => {
    const { s, day } = stub()
    for (const p of [{}, { rest: true, clear: true }, { routine_ids: ['a'], rest: true }]) expect((await day({ date: SAT, ...p })).problems[0].problem).toMatch(/exactly one/)
    expect((await day({ date: SAT, routine_ids: ['a', 'nope'] })).problems[0]).toEqual({ field: 'routine_ids', problem: expect.stringContaining('nope') })
    expect(s.puts).toHaveLength(0)
  })

  test('the date has to be one in the calendar; past ones are allowed, as on the day sheet', async () => {
    expect(overrideDayTool.schema.date.safeParse('2027-02-30').success).toBe(false)
    expect(overrideDayTool.schema.date.safeParse('02.01.2027').success).toBe(false)
    const { day } = stub()
    expect((await day({ date: '2026-12-20', routine_ids: ['b'] })).saved).toBe(true)
  })

  test('over another revision than the one seen, nothing is saved', async () => {
    const { s, day } = stub()
    const stale = await day({ date: SAT, rest: true, expected_revision: 3 })
    expect(stale).toMatchObject({ saved: false, conflict: true, revision: 4 })
    expect(stale.message).toMatch(/override_day/)
    s.race = { restSec: 60 }
    expect(await day({ date: SAT, rest: true, expected_revision: 4 })).toMatchObject({ saved: false, conflict: true })
    expect(s.doc.dayPlan).toEqual(DOC.dayPlan)
  })

  test('without a revision, a race is built again on the current profile', async () => {
    const { s, day } = stub()
    s.race = { restSec: 60 }
    expect((await day({ date: SAT, rest: true })).saved).toBe(true)
    expect(s.doc).toMatchObject({ restSec: 60, dayPlan: { [SAT]: 'rest' } })
  })

  test('needs Plans at Change directly', () => {
    expect(TOOL_NEEDS.override_day).toEqual(['plans', 'apply'])
    expect(toolAllowed('override_day', { plans: 'view', workouts: 'apply' })).toBe(false)
    expect(toolAllowed('override_day', { plans: 'apply' })).toBe(true)
  })
})

import { describe, test, expect, beforeEach, vi } from 'vitest'
import { deleteWorkoutTool, deleteExerciseTool } from '../src/delete-tools.js'
import { _resetWriteWindow } from '../src/write-tools.js'
import { toolAllowed } from '../src/server.js'

const DOC = {
  unit: 'kg',
  customEx: [{ id: 'mcA', n: 'My plank', bp: 'waist' }, { id: 'mcB', n: 'My row', bp: 'back' }],
  routines: [{ id: 'r1', name: 'Core', ex: [{ id: 'mcB', sets: 3, reps: 8 }] }],
  workouts: [
    { id: 'w1', d: '2026-12-30', name: 'Push', start: 1, end: 2, entries: [{ id: '0025', sets: [{ w: 40, r: 8, done: true }] }] },
    { id: 'w2', d: '2026-12-31', name: 'Core', start: 3, end: 4, entries: [{ id: 'mcA', sets: [{ w: 5, r: 8, done: true }] }] },
  ],
  exWeights: { '0025': { w: 40, d: '2026-12-30' }, mcA: { w: 5, d: '2026-12-31' } },
}
function stub(change = {}) {
  const s = { doc: { ...structuredClone(DOC), ...change }, rev: 4, puts: [] }
  const json = (status, body) => ({ ok: status < 300, status, json: async () => body })
  const fetchImpl = async (url, opts = {}) => {
    if (new URL(url).pathname === '/api/me') return json(200, { user: { id: 'u1' } })
    if (opts.method === 'PUT') { const b = JSON.parse(opts.body); s.puts.push(b); s.doc = b.state; s.rev++; return json(200, { ok: true, rev: s.rev }) }
    return json(200, { state: s.doc, rev: s.rev })
  }
  const o = { env: { OPENGYM_URL: 'http://127.0.0.1:3000', OPENGYM_TOKEN: 'tok.secret' }, fetchImpl }
  return { s, workout: p => deleteWorkoutTool.handler(p, o), exercise: p => deleteExerciseTool.handler(p, o) }
}

beforeEach(() => { _resetWriteWindow(); vi.spyOn(console, 'error').mockImplementation(() => {}) })

describe('delete_workout', () => {
  test('takes exactly that workout out, over the revision given', async () => {
    const { s, workout } = stub()
    const r = await workout({ workout_id: 'w1', confirm: true, expected_revision: 4 })
    expect(r).toMatchObject({ saved: true, deleted: { id: 'w1', date: '2026-12-30', name: 'Push', exercises: ['barbell bench press'], sets: 1 }, revision: 5 })
    expect(s.doc.workouts.map(w => w.id)).toEqual(['w2'])
    expect(s.puts[0].baseRev).toBe(4)
  })

  test('keeps the working weights as the app does, and says which came from that day', async () => {
    const { s, workout } = stub()
    const r = await workout({ workout_id: 'w1', confirm: true, expected_revision: 4 })
    expect(s.doc.exWeights).toEqual(DOC.exWeights)
    expect(r.weights_kept).toEqual([{ id: '0025', name: 'barbell bench press', weight: 40 }])
  })

  test('a dry run needs neither confirm nor a revision, saves nothing and gives the revision', async () => {
    const { s, workout } = stub()
    expect(await workout({ workout_id: 'w1', dry_run: true })).toMatchObject({ saved: false, dry_run: true, would_save: { deleted: { id: 'w1' } }, revision: 4 })
    expect(s.puts).toHaveLength(0)
  })

  test('without confirm or a revision, or with an unknown id, nothing is deleted', async () => {
    const { s, workout } = stub()
    expect((await workout({ workout_id: 'w1', expected_revision: 4 })).problems[0].field).toBe('confirm')
    expect((await workout({ workout_id: 'w1', confirm: true })).problems[0].field).toBe('expected_revision')
    expect((await workout({ workout_id: 'nope', confirm: true, expected_revision: 4 })).problems[0].field).toBe('workout_id')
    expect(s.puts).toHaveLength(0)
  })

  test('a profile that moved on is a conflict that names the right tool', async () => {
    const { s, workout } = stub()
    const r = await workout({ workout_id: 'w1', confirm: true, expected_revision: 3 })
    expect(r).toMatchObject({ saved: false, conflict: true, revision: 4 })
    expect(r.message).toMatch(/delete_workout/)
    expect(r.message).not.toMatch(/routine/)
    expect(s.puts).toHaveLength(0)
  })
})

describe('delete_exercise', () => {
  test('removes an own exercise; logged sets keep its name and muscles', async () => {
    const { s, exercise } = stub()
    const r = await exercise({ exercise_id: 'mcA', confirm: true, expected_revision: 4 })
    expect(r).toMatchObject({ saved: true, deleted: { id: 'mcA', name: 'My plank' }, logged_in: 1 })
    expect(s.doc.customEx.map(c => c.id)).toEqual(['mcB'])
    expect(s.doc.workouts[1].entries[0]).toMatchObject({ id: 'mcA', n: 'My plank', sets: [{ w: 5, r: 8, done: true }], muscleSnapshot: { n: 'My plank', bp: 'waist' } })
    expect(s.doc.workouts[0]).toEqual(DOC.workouts[0])
    expect(s.doc.exWeights).toEqual({ '0025': DOC.exWeights['0025'] })
  })

  test('one still in a routine is refused, with the routine named', async () => {
    const { s, exercise } = stub()
    const r = await exercise({ exercise_id: 'mcB', confirm: true, expected_revision: 4 })
    expect(r.saved).toBe(false)
    expect(r.problems[0].used_in).toEqual({ routines: [{ id: 'r1', name: 'Core' }] })
    expect(s.puts).toHaveLength(0)
  })

  test('so is one planned as a backup, or with a target in a programme', async () => {
    const backup = stub({ routines: [{ id: 'r1', name: 'Core', ex: [{ id: '0025', subs: ['mcA'] }] }] })
    expect((await backup.exercise({ exercise_id: 'mcA', dry_run: true })).problems[0].used_in.routines).toEqual([{ id: 'r1', name: 'Core' }])
    const prog = stub({ programmes: { p1: { id: 'p1', name: 'Block', weeks: [{ t: { 'r1:mcA': { pct: 80 } } }] } } })
    expect((await prog.exercise({ exercise_id: 'mcA', dry_run: true })).problems[0].used_in.programmes).toEqual([{ id: 'p1', name: 'Block' }])
  })

  test('a library exercise or an unknown id is refused', async () => {
    const { s, exercise } = stub()
    expect((await exercise({ exercise_id: '0025', confirm: true, expected_revision: 4 })).problems[0].problem).toMatch(/library/)
    expect((await exercise({ exercise_id: 'nope', confirm: true, expected_revision: 4 })).problems[0].problem).toMatch(/no exercise/)
    expect(s.puts).toHaveLength(0)
  })

  test('a star the token may not take away is said, not touched', async () => {
    const { s, exercise } = stub({ favEx: ['mcA'] })
    const r = await exercise({ exercise_id: 'mcA', confirm: true, expected_revision: 4 })
    expect(r.still_starred).toBe(true)
    expect(s.doc.favEx).toEqual(['mcA'])
  })

  test('needs confirm and a revision', async () => {
    const { exercise } = stub()
    expect((await exercise({ exercise_id: 'mcA', expected_revision: 4 })).problems[0].field).toBe('confirm')
    expect((await exercise({ exercise_id: 'mcA', confirm: true })).problems[0].field).toBe('expected_revision')
  })
})

describe('what a token needs', () => {
  test('deleting a workout with Workouts at Change directly', () => {
    expect(toolAllowed('delete_workout', { workouts: 'view', plans: 'apply' })).toBe(false)
    expect(toolAllowed('delete_workout', { workouts: 'apply' })).toBe(true)
  })
  test('deleting an exercise takes both Workouts and Plans, since it reads and writes both', () => {
    expect(toolAllowed('delete_exercise', { workouts: 'apply', plans: 'apply' })).toBe(true)
    expect(toolAllowed('delete_exercise', { workouts: 'apply', plans: 'view' })).toBe(false)
    expect(toolAllowed('delete_exercise', { workouts: 'view', plans: 'apply' })).toBe(false)
  })
})

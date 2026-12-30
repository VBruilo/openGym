import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest'
import { listActivities } from '../src/activity-tools.js'
import { withProfile } from '../src/state.js'
import { toolAllowed } from '../src/server.js'

const at = (d, hh) => new Date(`${d}T${hh}:00`).getTime()
const ACTIVITIES = {
  ah1: { d: '2026-12-14', sport: 'run', min: 48, km: 8, at: at('2026-12-14', '18:10'), src: 'ah', _ts: 1 },
  ah2: { d: '2026-12-16', sport: 'run', min: 66, km: 11, at: at('2026-12-16', '07:00'), title: 'Tempo', src: 'ah', _ts: 1 },
  ah3: { d: '2026-12-17', sport: 'ride', min: 60, km: 25, src: 'ah', _ts: 1 },
  m1: { d: '2026-12-18', sport: 'yoga', min: 30, src: 'manual', _ts: 1 },
  gone: { _ts: 5 },
}
const read = (args = {}, state = { unit: 'kg', activities: ACTIVITIES }) =>
  withProfile({ state, user: { id: 'a', name: 'Ana' } }, () => listActivities.handler(args))

describe('list_activities', () => {
  beforeEach(() => vi.useFakeTimers({ now: at('2026-12-31', '12:00'), toFake: ['Date'] }))
  afterEach(() => vi.useRealTimers())

  test('newest first, a removed one left out', () => {
    const r = read()
    expect(r.activities.map(a => a.id)).toEqual(['m1', 'ah3', 'ah2', 'ah1'])
    expect(r).toMatchObject({ total_count: 4, matching_count: 4, returned_count: 4, truncated: false })
  })

  test('a run carries its duration, distance, pace, speed, start and source', () => {
    expect(read({ from: '2026-12-16', to: '2026-12-16' }).activities).toEqual([{
      id: 'ah2', date: '2026-12-16', sport: 'run', name: 'Tempo', minutes: 66, distance_km: 11,
      pace_per_km: '6:00', speed_kmh: 10, started_at: at('2026-12-16', '07:00'), source: 'Apple Health',
    }])
  })

  test('a ride has a speed and no pace; without a distance there is neither', () => {
    const [yoga, ride] = read({ from: '2026-12-17' }).activities
    expect(ride).toMatchObject({ speed_kmh: 25 })
    expect(ride).not.toHaveProperty('pace_per_km')
    expect(yoga).toEqual({ id: 'm1', date: '2026-12-18', sport: 'yoga', name: 'Yoga & pilates', minutes: 30, source: 'entered by hand' })
  })

  test('a pace that rounds up to a full minute says so', () => {
    const state = { activities: { a: { d: '2026-12-14', sport: 'run', min: 299, km: 50, src: 'ah' } } }
    expect(read({}, state).activities[0].pace_per_km).toBe('5:59')
    state.activities.a = { ...state.activities.a, min: 60, km: 10.01 }
    expect(read({}, state).activities[0].pace_per_km).toBe('6:00')
  })

  test('filters by sport and range, and the totals are of everything that matched, not the page', () => {
    const r = read({ sport: 'run', limit: 1 })
    expect(r.activities.map(a => a.id)).toEqual(['ah2'])
    expect(r).toMatchObject({ matching_count: 2, returned_count: 1, truncated: true, totals: { minutes: 114, distance_km: 19 } })
  })

  test('`to` defaults to today', () => {
    const state = { activities: { f: { d: '2027-01-02', sport: 'run', min: 30, src: 'manual' } } }
    expect(read({}, state).activities).toEqual([])
    expect(read({ to: '2027-01-03' }, state).activities).toHaveLength(1)
  })

  test('none in the profile says where they come from', () => {
    const r = read({}, { unit: 'kg' })
    expect(r).toMatchObject({ total_count: 0, activities: [] })
    expect(r.note).toMatch(/Apple Health/)
  })

  test('a profile that never synced says so', () => {
    expect(read({}, null).error).toMatch(/no synced state yet/)
  })

  test('is part of Workouts at See', () => {
    expect(toolAllowed('list_activities', { workouts: 'view' })).toBe(true)
    expect(toolAllowed('list_activities', { plans: 'apply' })).toBe(false)
  })
})

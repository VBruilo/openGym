// delete_workout, delete_exercise and list_activities against the real api/server.js in a child
// process, on a temp data directory and through a scoped token: above all, that a phone still
// holding the old copy does not bring a deleted workout or exercise back.
// Needs api/'s dependencies, like log-workout.e2e.test.js.
import { describe, test, expect, beforeAll, afterAll } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { mergeStates } from '../../frontend/src/lib/sync-merge.ts'
import { deleteWorkoutTool, deleteExerciseTool } from '../src/delete-tools.js'
import { listActivities } from '../src/activity-tools.js'
import { withProfile } from '../src/state.js'

const API = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'api')
const HAVE_API = fs.existsSync(path.join(API, 'node_modules', '@simplewebauthn', 'server'))
if (!HAVE_API && process.env.CI) throw new Error('api/node_modules is missing: run `npm ci` in api/ before the MCP tests in CI')

const SECRET = crypto.randomBytes(32).toString('hex')
const UID = 'u_del_1'
const sign = (payload, how) => payload + '.' + crypto.createHmac('sha256', SECRET).update(payload).digest(how)
const SESSION = sign(`${UID}:${Date.now() + 86400000}:0`, 'base64url')
const COOKIE = 'gymsid=' + sign(`${UID}:${Date.now() + 86400000}:0:c`, 'base64url')
const at = (d, hh) => new Date(`${d}T${hh}:00`).getTime()
const workout = (id, d, ex) => ({ id, d, start: at(d, '18:00'), end: at(d, '19:00'), name: id, prs: [], entries: [{ id: ex, sets: [{ w: 40, r: 8, done: true }], topW: 40, target: null }] })
const DOC = {
  unit: 'kg', restSec: 120,
  routines: [{ id: 'r1', name: 'Push', ex: [{ id: '0025', sets: 3, reps: 5, weight: 100, mode: 'reps' }], _ts: 1000 }],
  week: { 1: ['r1'] },
  workouts: [workout('w-keep', '2026-10-13', 'mcA'), workout('w-gone', '2026-10-14', '0025')],
  exWeights: { '0025': { w: 40, d: '2026-10-14' } },
  customEx: [{ id: 'mcA', n: 'My plank', bp: 'waist', _ts: 1000 }],
  activities: { ah1: { d: '2026-10-15', sport: 'run', min: 48, km: 8, src: 'ah', _ts: 1000 } },
  bodyweight: [], _rev: 5, _wid: 'w-seed', _ts: 1000,
}

let child, dataDir, base, token, log = ''
const stored = () => JSON.parse(fs.readFileSync(path.join(dataDir, `state-${UID}.json`), 'utf8'))
const env = () => ({ OPENGYM_URL: base, OPENGYM_TOKEN: token })
const phone = async (p, opts = {}) => {
  const r = await fetch(base + p, { ...opts, headers: { authorization: 'Bearer ' + SESSION, 'content-type': 'application/json' } })
  return { status: r.status, body: await r.json() }
}

describe.skipIf(!HAVE_API)('the delete tools against the real api', () => {
  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gym-mcp-del-'))
    fs.writeFileSync(path.join(dataDir, 'secret'), SECRET, { mode: 0o600 })
    fs.writeFileSync(path.join(dataDir, 'db.json'), JSON.stringify({ users: [{ id: UID, name: 'Matt', created: new Date().toISOString() }], creds: [], subs: [], invites: [] }))
    fs.writeFileSync(path.join(dataDir, `state-${UID}.json`), JSON.stringify(DOC))
    child = spawn(process.execPath, ['server.js'], {
      cwd: API, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PORT: '0', DATA_DIR: dataDir, ORIGIN: 'http://localhost:8080', RP_ID: 'localhost' },
    })
    child.stderr.on('data', d => { log += d })
    const port = await new Promise((resolve, reject) => {
      const give = setTimeout(() => reject(new Error('server never announced a port:\n' + log)), 20000)
      child.stdout.on('data', d => { log += d; const m = /gym-api on :(\d+)/.exec(log); if (m) { clearTimeout(give); resolve(+m[1]) } })
      child.once('exit', code => { clearTimeout(give); reject(new Error(`server exited (${code}):\n${log}`)) })
    })
    base = `http://127.0.0.1:${port}`
    const made = await fetch(base + '/api/tokens', { method: 'POST', headers: { Cookie: COOKIE, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'test', scopes: { workouts: 'apply', plans: 'apply' } }) })
    token = (await made.json()).token
  }, 30000)
  afterAll(() => {
    child?.kill('SIGKILL')
    if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true })
  })

  test('a token with Workouts at See is handed the activities', async () => {
    const r = await fetch(base + '/api/token/data', { headers: { authorization: 'Bearer ' + token } })
    const { state } = await r.json()
    const out = withProfile({ state, user: { id: UID, name: 'Matt' } }, () => listActivities.handler({ to: '2026-12-31' }))
    expect(out.activities).toMatchObject([{ id: 'ah1', sport: 'run', distance_km: 8, pace_per_km: '6:00' }])
  })

  test('a phone with an unsent change and the old copy does not bring either back', async () => {
    const old = (await phone('/api/data')).body
    const pre = await deleteWorkoutTool.handler({ workout_id: 'w-gone', dry_run: true }, { env: env() })
    const w = await deleteWorkoutTool.handler({ workout_id: 'w-gone', confirm: true, expected_revision: pre.revision }, { env: env() })
    expect(w.saved).toBe(true)
    const x = await deleteExerciseTool.handler({ exercise_id: 'mcA', confirm: true, expected_revision: w.revision }, { env: env() })
    expect(x.saved).toBe(true)
    expect(stored().deleted.workouts['w-gone']).toBeGreaterThan(0)
    expect(stored().deleted.customEx.mcA).toBeGreaterThan(0)

    // the phone pushes over the revision it last saw, is told 409, merges as the app does, retries
    const mine = { ...old.state, restSec: 75, _ts: Date.now(), edited: { ...(old.state.edited || {}), restSec: Date.now() } }
    const push = (state, rev, wid) => phone('/api/data', { method: 'PUT', body: JSON.stringify({ state, baseRev: rev, baseWid: wid }) })
    const refused = await push(mine, old.rev, old.state._wid)
    expect(refused.status).toBe(409)
    const theirs = refused.body.state
    const again = await push(mergeStates(mine, theirs), refused.body.rev, theirs._wid)
    expect(again.status).toBe(200)

    const S = stored()
    expect(S.restSec).toBe(75)
    expect(S.workouts.map(v => v.id)).toEqual(['w-keep'])
    expect(S.customEx).toEqual([])
    expect(S.workouts[0].entries[0]).toMatchObject({ n: 'My plank', muscleSnapshot: { bp: 'waist' } })
    expect(S.routines).toEqual(DOC.routines)
    expect(S.activities).toEqual(DOC.activities)
  })
})

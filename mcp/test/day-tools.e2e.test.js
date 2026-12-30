// override_day against the real api/server.js in a child process, on a temp data directory and
// through a scoped token: above all, that a phone still holding the old copy does not undo a day
// that was set or cleared here.
// Needs api/'s dependencies, like log-workout.e2e.test.js.
import { describe, test, expect, beforeAll, afterAll } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { mergeStates } from '../../frontend/src/lib/sync-merge.ts'
import { overrideDayTool } from '../src/day-tools.js'

const API = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'api')
const HAVE_API = fs.existsSync(path.join(API, 'node_modules', '@simplewebauthn', 'server'))
if (!HAVE_API && process.env.CI) throw new Error('api/node_modules is missing: run `npm ci` in api/ before the MCP tests in CI')

const SECRET = crypto.randomBytes(32).toString('hex')
const UID = 'u_day_1'
const sign = (payload, how) => payload + '.' + crypto.createHmac('sha256', SECRET).update(payload).digest(how)
const SESSION = sign(`${UID}:${Date.now() + 86400000}:0`, 'base64url')
const COOKIE = 'gymsid=' + sign(`${UID}:${Date.now() + 86400000}:0:c`, 'base64url')
const SAT = '2027-01-02', MON = '2027-01-04', WED = '2027-01-06'
const routine = (id, name) => ({ id, name, ex: [{ id: '0025', sets: 3, reps: 5, weight: 100, mode: 'reps' }], _ts: 1000 })
const DOC = {
  unit: 'kg', restSec: 120,
  routines: [routine('r1', 'Push'), routine('r2', 'Pull')],
  week: { 1: ['r1'], 3: ['r2'] },
  dayPlan: { [MON]: 'r2', [WED]: 'r1' }, dayPlanIds: { [WED]: ['r1', 'r2'] },
  workouts: [], bodyweight: [], _rev: 5, _wid: 'w-seed', _ts: 1000,
}

let child, dataDir, base, token, log = ''
const stored = () => JSON.parse(fs.readFileSync(path.join(dataDir, `state-${UID}.json`), 'utf8'))
const env = () => ({ OPENGYM_URL: base, OPENGYM_TOKEN: token })
const phone = async (p, opts = {}) => {
  const r = await fetch(base + p, { ...opts, headers: { authorization: 'Bearer ' + SESSION, 'content-type': 'application/json' } })
  return { status: r.status, body: await r.json() }
}

describe.skipIf(!HAVE_API)('override_day against the real api', () => {
  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gym-mcp-day-'))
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
    const made = await fetch(base + '/api/tokens', { method: 'POST', headers: { Cookie: COOKIE, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'test', scopes: { plans: 'apply' } }) })
    token = (await made.json()).token
  }, 30000)
  afterAll(() => {
    child?.kill('SIGKILL')
    if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true })
  })

  test('days set, rested and cleared here survive a phone with an unsent change and the old copy', async () => {
    const old = (await phone('/api/data')).body
    const day = p => overrideDayTool.handler(p, { env: env() })
    const pre = await day({ date: SAT, routine_ids: ['r2', 'r1'], dry_run: true })
    expect(stored().dayPlan).toEqual(DOC.dayPlan)
    const set = await day({ date: SAT, routine_ids: ['r2', 'r1'], expected_revision: pre.revision })
    expect(set.saved).toBe(true)
    expect(await day({ date: MON, clear: true, expected_revision: pre.revision })).toMatchObject({ saved: false, conflict: true })
    expect((await day({ date: MON, clear: true, expected_revision: set.revision })).after.routines).toEqual([{ id: 'r1', name: 'Push' }])
    expect((await day({ date: WED, rest: true })).after).toEqual({ routines: [], override: 'rest' })
    const want = { dayPlan: { [SAT]: 'r2', [WED]: 'rest' }, dayPlanIds: { [SAT]: ['r2', 'r1'] }, week: DOC.week }
    expect(stored()).toMatchObject(want)
    expect(stored().dayPlan).toEqual(want.dayPlan)

    // the phone pushes over the revision it last saw, is told 409, merges as the app does, retries
    const mine = { ...old.state, restSec: 75, _ts: Date.now(), edited: { ...(old.state.edited || {}), restSec: Date.now() } }
    const push = (state, rev, wid) => phone('/api/data', { method: 'PUT', body: JSON.stringify({ state, baseRev: rev, baseWid: wid }) })
    const refused = await push(mine, old.rev, old.state._wid)
    expect(refused.status).toBe(409)
    const theirs = refused.body.state
    expect((await push(mergeStates(mine, theirs), refused.body.rev, theirs._wid)).status).toBe(200)

    const S = stored()
    expect(S.restSec).toBe(75)
    expect(S.dayPlan).toEqual(want.dayPlan)
    expect(S.dayPlanIds).toEqual(want.dayPlanIds)
    expect(S.week).toEqual(DOC.week)
    expect(S.routines).toEqual(DOC.routines)
  })
})

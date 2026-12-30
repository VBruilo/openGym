/* delete_workout and delete_exercise: what the app's own delete buttons do (sheets.jsx deleteWorkout,
   deleteCustomEx), under the contract of delete_routine: confirm: true, and the exact revision the
   user saw or nothing. The api records each removal (api/sync-stamps.js), which is what keeps a
   phone still holding the old copy from bringing it back.

   A dry run needs neither confirm nor a revision and answers with the revision to pass. */
import { z } from 'zod'
import { writePlan } from './routine-tools.js'
import { withCustomsIndexed } from './tools.js'
import { EXIDX, exOr } from '../../frontend/src/lib/exercises.ts'
import { setsDone } from '../../frontend/src/lib/history.ts'
import { exerciseMuscleSnapshot } from '../../frontend/src/lib/muscles.ts'
import { favIds } from '../../frontend/src/lib/favourites.js'

const list = v => (Array.isArray(v) ? v : [])
const problem = (field, text, more = {}) => ({ problems: [{ field, problem: text, ...more }] })

// The guard and the write both share. writePlan's conflict speaks of routines; this one does not.
async function remove(p, { tool, change, view, env, fetchImpl }) {
  const dryRun = p.dry_run === true
  if (!dryRun && p.confirm !== true) return { saved: false, ...problem('confirm', 'ask the user first, then pass confirm: true') }
  if (!dryRun && !Number.isInteger(p.expected_revision)) return { saved: false, ...problem('expected_revision', `call ${tool} with dry_run: true first and pass the revision it answers`) }
  const out = await writePlan({ env, fetchImpl, dryRun, exact: p.expected_revision ?? null, change, view })
  if (out.conflict) out.message = `The profile changed since revision ${p.expected_revision}. Nothing was deleted: call ${tool} with dry_run: true again and check with the user before retrying.`
  return out
}

const safeguards = {
  confirm: z.literal(true).optional().describe('The user agreed to this delete. Needed unless dry_run.'),
  expected_revision: z.number().int().min(0).optional().describe('The revision the dry run answered with. Needed unless dry_run.'),
  dry_run: z.boolean().optional().describe('Show what would go, and the revision to pass, without deleting.'),
}

export const deleteWorkoutTool = {
  name: 'delete_workout',
  description: [
    'Delete one logged workout from the history, for good, on every device. Routines and the plan stay.',
    'Call with dry_run: true first, show the user the workout it names (date, name, exercises), and only after their yes call again with confirm: true and the revision from the dry run as expected_revision. If the profile changed since, nothing is deleted.',
    'As in the app, the remembered working weights stay: `weights_kept` lists those last set on that day, which can still prefill the next session.',
  ].join(' '),
  schema: { workout_id: z.string().min(1).describe('The id from list_workouts.'), ...safeguards },
  handler: async (p, { env = process.env, fetchImpl } = {}) => remove(p, {
    tool: 'delete_workout', env, fetchImpl,
    change: S => {
      const w = list(S.workouts).find(x => x && x.id === p.workout_id)
      if (!w) return problem('workout_id', 'no workout with this id; list_workouts has them')
      S.workouts = S.workouts.filter(x => x !== w)
      return { workout: w, what: `workout ${w.id} deleted` }
    },
    view: (S, { workout: w }) => withCustomsIndexed(S, () => {
      const ids = [...new Set(list(w.entries).map(e => e.id))]
      const kept = ids.filter(id => S.exWeights?.[id]?.w > 0 && S.exWeights[id].d === w.d)
      return {
        deleted: { id: w.id, date: w.d, name: w.name || null, exercises: ids.map(id => exOr(id).n), sets: setsDone(w) },
        ...(kept.length ? { weights_kept: kept.map(id => ({ id, name: exOr(id).n, weight: S.exWeights[id].w })) } : {}),
      }
    }),
  }),
}

const named = x => ({ id: x.id, name: x.name || null })

// Where a plan still names the exercise: a slot, a slot's backup, a programme's target.
function plansWith(S, id) {
  const routines = list(S.routines).filter(r => list(r?.ex).some(e => e?.id === id || list(e?.subs).includes(id))).map(named)
  const programmes = Object.values(S.programmes || {}).filter(g => list(g?.weeks).some(w => Object.keys(w?.t || {}).some(k => k === id || k.endsWith(':' + id)))).map(named)
  return { ...(routines.length ? { routines } : {}), ...(programmes.length ? { programmes } : {}) }
}

export const deleteExerciseTool = {
  name: 'delete_exercise',
  description: [
    'Delete one of the user\'s own exercises (search_exercises marks them own: true). Library exercises cannot be deleted.',
    'Refused while a routine or programme still uses it, with those listed in `used_in`: take it out there first, with the user\'s agreement. Logged workouts keep their sets and its name; `logged_in` says how many there are.',
    'Call with dry_run: true first, show the user the name, and only after their yes call again with confirm: true and the revision from the dry run as expected_revision. If the profile changed since, nothing is deleted.',
  ].join(' '),
  schema: { exercise_id: z.string().min(1).describe('The id from search_exercises.'), ...safeguards },
  handler: async (p, { env = process.env, fetchImpl } = {}) => remove(p, {
    tool: 'delete_exercise', env, fetchImpl,
    change: S => {
      const id = p.exercise_id
      const ex = list(S.customEx).find(c => c?.id === id)
      if (!ex) return problem('exercise_id', EXIDX[id] ? 'this is a library exercise; only the user\'s own can be deleted' : 'no exercise with this id; search_exercises has them')
      const used_in = plansWith(S, id)
      if (Object.keys(used_in).length) return problem('exercise_id', 'still planned: take it out of these first', { used_in })
      // Its name and muscles stay on the history, as the app's delete leaves them.
      const snapshot = exerciseMuscleSnapshot(ex)
      const logged = list(S.workouts).filter(w => list(w?.entries).some(e => e?.id === id))
      for (const w of logged) for (const e of w.entries) {
        if (e?.id !== id) continue
        e.n = ex.n
        if (!Object.keys(e.muscleSnapshot || {}).length) e.muscleSnapshot = snapshot
      }
      S.customEx = S.customEx.filter(c => c !== ex)
      if (S.exWeights) delete S.exWeights[id]
      return { exercise: ex, logged: logged.length, what: `exercise ${id} deleted` }
    },
    view: (S, { exercise: ex, logged }) => ({
      deleted: { id: ex.id, name: ex.n },
      logged_in: logged,
      // Favourites are a setting, which no token may write (api/tokens.js).
      ...(favIds(S).includes(ex.id) ? { still_starred: true } : {}),
    }),
  }),
}

export const DELETE_TOOLS = [deleteWorkoutTool, deleteExerciseTool]

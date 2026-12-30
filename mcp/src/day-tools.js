/* override_day: one calendar date planned by hand, what the app's day sheet does (sheets.jsx
   DayOverride) through the same helper (day-pick.ts setDayPick). The weekday table is never touched.
   The api stamps the change per date, a cleared one included (api/sync-stamps.js), which is what
   keeps a phone still holding the old copy from putting it back.

   Saved like update_routine: given expected_revision, over exactly that revision or not at all. */
import { z } from 'zod'
import { isoDate } from './tools.js'
import { writePlan } from './routine-tools.js'
import { effectiveRoutineIds } from '../../frontend/src/lib/history.ts'
import { dayPick, setDayPick } from '../../frontend/src/lib/day-pick.ts'
import { WEEKDAYS } from '../../frontend/src/lib/routine-write.ts'

const problem = (field, text) => ({ problems: [{ field, problem: text }] })
const MAX_ROUTINES = 10

/** What the date holds with no override: the weekday's routines, a coach week's session in front. */
function weeklyIds(S, iso) {
  const { [iso]: _, ...dayPlan } = S.dayPlan || {}
  return effectiveRoutineIds({ ...S, dayPlan }, iso)
}

function dayView(S, iso) {
  const named = id => ({ id, name: S.routines.find(r => r.id === id)?.name || null })
  const picked = dayPick(S, iso)
  return {
    routines: effectiveRoutineIds(S, iso).map(named),
    override: S.dayPlan?.[iso] === 'rest' ? 'rest' : picked.length ? picked : null,
  }
}

export const overrideDayTool = {
  name: 'override_day',
  description: [
    'Plan one calendar date by hand: other routines, a rest day, or back to the weekly plan. The weekly plan itself is not changed (update_routine with `weekdays` does that).',
    'Pass exactly one of `routine_ids` (everything the date should hold, in order; it replaces what was planned there), `rest: true` or `clear: true` (drop the override).',
    'Call with dry_run: true first, show the user the date `before` and `after`, and save once they agree, with the dry run\'s revision as expected_revision: if the profile moved since, nothing is saved.',
    'As in the app, picking just what the weekly plan has anyway leaves no override, and in a coach week or rotation a session picked here is pinned to that date.',
  ].join(' '),
  schema: {
    date: isoDate().describe('The date as YYYY-MM-DD.'),
    routine_ids: z.array(z.string().min(1)).min(1).max(MAX_ROUTINES).optional().describe('Routine ids from list_routines, one or several, in the order to train them.'),
    rest: z.literal(true).optional().describe('Make the date a rest day.'),
    clear: z.literal(true).optional().describe('Remove the override: the weekly plan applies again.'),
    expected_revision: z.number().int().min(0).optional().describe('The revision the dry run answered with.'),
    dry_run: z.boolean().optional().describe('Show the date before and after, without saving.'),
  },
  handler: async (p, { env = process.env, fetchImpl } = {}) => {
    if ([p.routine_ids != null, p.rest === true, p.clear === true].filter(Boolean).length !== 1) {
      return { saved: false, ...problem('date', 'pass exactly one of routine_ids, rest: true or clear: true') }
    }
    const out = await writePlan({
      env, fetchImpl, dryRun: p.dry_run === true, exact: p.expected_revision ?? null,
      change: S => {
        S.routines = Array.isArray(S.routines) ? S.routines : []
        S.week = S.week || {}
        const ids = [...new Set(p.routine_ids || [])]
        const unknown = ids.filter(id => !S.routines.some(r => r?.id === id))
        if (unknown.length) return problem('routine_ids', `no routine with id ${unknown.join(', ')}; list_routines has them`)
        const before = dayView(S, p.date), weekly = weeklyIds(S, p.date)
        setDayPick(S, p.date, p.rest ? 'rest' : p.clear || ids.join('\n') === weekly.join('\n') ? null : ids)
        return { before, what: `plan for ${p.date} changed` }
      },
      view: (S, { before }) => ({ date: p.date, weekday: WEEKDAYS[new Date(p.date + 'T12:00:00').getDay()], before, after: dayView(S, p.date) }),
    })
    if (out.conflict) out.message = `The profile changed since revision ${p.expected_revision}. Nothing was saved: call override_day with dry_run: true again and check with the user before retrying.`
    return out
  },
}

export const DAY_TOOLS = [overrideDayTool]

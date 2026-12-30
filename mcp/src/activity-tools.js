/* list_activities: sport outside the gym (S.activities, frontend/src/lib/activities.js), which no
   workout tool shows: runs, rides and matches the phone read from Apple Health or Health Connect
   (a Garmin or Strava session lands there), imported ones and those entered by hand. Read-only, and
   part of Workouts, as the api files it (api/tokens.js KEY_CATEGORY). */
import { z } from 'zod'
import { isoDate } from './tools.js'
import { getState } from './state.js'
import { t } from './i18n.js'
import { activitiesOf, activityName, SPORTS } from '../../frontend/src/lib/activities.js'

const SOURCE = { ah: 'Apple Health', hc: 'Health Connect', import: 'import', manual: 'entered by hand', or: 'openRunning' }
const ON_FOOT = new Set(['run', 'hike'])
const localIso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')
const round = (n, by) => Math.round(n * by) / by

// Rounded as whole seconds first, so 5:59.6 reads 6:00 and never 5:60.
const paceOf = (min, km) => { const s = Math.round(min * 60 / km); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` }

const view = a => ({
  id: a.id, date: a.d, sport: a.sport, name: activityName(a), minutes: a.min,
  ...(a.km ? { distance_km: a.km, ...(ON_FOOT.has(a.sport) ? { pace_per_km: paceOf(a.min, a.km) } : {}), speed_kmh: round(a.km / (a.min / 60), 10) } : {}),
  ...(a.at ? { started_at: a.at } : {}),
  ...(a.note ? { note: a.note } : {}),
  source: SOURCE[a.src],
})

export const listActivities = {
  name: 'list_activities',
  description: [
    'List the user\'s sport outside the gym, newest first: runs, rides, swims, matches. They come from Apple Health or Health Connect (where Garmin, Strava and watches save them), from an import, or were entered by hand.',
    'These are not workouts: list_workouts, get_workout and muscle_balance do not include them, so read both before judging how much someone trained.',
    'Each has its date, sport, whole minutes, and with a distance `distance_km`, the average `speed_kmh` and, on foot, `pace_per_km` (worked out from the whole minutes, so a few seconds off the watch). `totals` covers everything that matched, not only the page.',
    'openGym keeps no heart rate, splits or elevation for them: those stay in the app that recorded the session.',
  ].join(' '),
  schema: {
    from: isoDate().optional().describe('Inclusive start date YYYY-MM-DD. Defaults to no lower bound.'),
    to: isoDate().optional().describe('Inclusive end date YYYY-MM-DD. Defaults to today.'),
    sport: z.enum(SPORTS).optional().describe('Only this sport.'),
    limit: z.number().int().min(1).max(200).optional().describe('Max items to return. Defaults to 25.'),
  },
  handler: ({ from, to, sport, limit = 25 } = {}) => {
    const S = getState()
    if (!S) return { error: t('no_state') }
    const all = activitiesOf(S)
    const end = to || localIso(new Date())
    const hits = all.filter(a => (!from || a.d >= from) && a.d <= end && (!sport || a.sport === sport))
    const page = hits.slice(0, limit)
    return {
      total_count: all.length,
      matching_count: hits.length,
      returned_count: page.length,
      truncated: page.length < hits.length,
      totals: { minutes: hits.reduce((n, a) => n + a.min, 0), distance_km: round(hits.reduce((n, a) => n + (a.km || 0), 0), 100) },
      activities: page.map(view),
      ...(all.length ? {} : { note: 'No activities in this profile. The phone app brings them in from Apple Health or Health Connect once "Runs, rides and matches from other apps" is on in its Settings.' }),
    }
  },
}

export const ACTIVITY_TOOLS = [listActivities]

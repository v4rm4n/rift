import { row, rows } from './db.ts'

export type Sizes = { total: number; drawings: number; pictures: number; history: number }

/** What Rift takes up right now. Everything lives in the database, pictures and videos included. */
export const sizes = async (): Promise<Sizes> => (await row<Sizes>(`SELECT
  pg_database_size(current_database()) AS total,
  pg_total_relation_size('module') AS drawings,
  pg_total_relation_size('asset') + pg_total_relation_size('asset_part') + pg_total_relation_size('asset_use') AS pictures,
  pg_total_relation_size('version') + pg_total_relation_size('proposal') AS history`))!

/** Note today's size, replacing what was noted earlier today. */
export async function measure() {
  const s = await sizes()
  await rows(`INSERT INTO storage VALUES (current_date, $1, $2, $3, $4)
    ON CONFLICT (day) DO UPDATE SET total = $1, drawings = $2, pictures = $3, history = $4`, [s.total, s.drawings, s.pictures, s.history])
}

/** The last 30 days that were measured, oldest first. */
export const growth = () => rows<{ day: string; total: number }>(`SELECT to_char(day, 'YYYY-MM-DD') AS day, total FROM storage WHERE day > current_date - 30 ORDER BY day`)

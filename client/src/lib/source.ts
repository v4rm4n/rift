import { useEffect, useState } from 'react'
import { api } from './api.ts'

let asked: Promise<string | null> | null = null
/** Where the source of this very Rift can be had, or null when whoever runs it hasn't said. */
export function useSource() {
  const [at, setAt] = useState<string | null>(null)
  useEffect(() => { void (asked ??= api.get<{ source: string | null }>('/door').then((d) => d.source, () => { asked = null; return null })).then(setAt) }, [])
  return at
}

import { useCallback, useEffect, useState } from 'react'
import { api } from './api.ts'
import { oops } from './notes.ts'

/** Something from the server, and a way to fetch it again. An answer that comes too late is dropped. */
export function useLoad<T>(path: string): [T | null, () => void] {
  const [v, set] = useState<T | null>(null)
  const [turn, setTurn] = useState(0)
  useEffect(() => {
    let old = false
    api.get<T>(path).then((r) => { if (!old) set(r) }).catch((e) => { if (!old) oops(e) })
    return () => { old = true }
  }, [path, turn])
  return [v, useCallback(() => setTurn((n) => n + 1), [])]
}

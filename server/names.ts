const CURSOR = ['#e5383b', '#1c6fe0', '#e08e00', '#12935a', '#8b3fd9', '#d6337a', '#0b8f9c', '#d9560b']
/** A steady colour for someone's cursor and avatar. */
export function colorOf(id: string): string {
  let h = 0
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) | 0
  return CURSOR[Math.abs(h) % CURSOR.length]
}

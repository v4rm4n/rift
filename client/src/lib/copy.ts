import { oops, say } from './notes.ts'

/** Copy text. Browsers offer the modern way only over https, so plain http gets the old one. */
export async function copy(text: string, done: string) {
  try {
    if (navigator.clipboard) await navigator.clipboard.writeText(text)
    else {
      const t = Object.assign(document.createElement('textarea'), { value: text })
      t.style.cssText = 'position:fixed;opacity:0'
      document.body.append(t)
      t.select()
      const ok = document.execCommand('copy')
      t.remove()
      if (!ok) throw new Error()
    }
    say(done)
  } catch { oops(`Copy it by hand: ${text}`) }
}

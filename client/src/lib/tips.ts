/**
 * Hover labels. One label for the whole page, on top of everything, so panels can't
 * cut it off and neighbouring buttons can't cover it.
 */
export function startTips() {
  const tip = document.createElement('div')
  tip.className = 'tip'
  tip.setAttribute('aria-hidden', 'true') // the buttons carry their own names
  document.body.append(tip)
  let on: HTMLElement | null = null
  let timer = 0

  const hide = () => { clearTimeout(timer); on = null; tip.classList.remove('on') }
  const show = () => {
    if (!on?.isConnected || !on.dataset.tip) return hide()
    tip.textContent = on.dataset.tip
    const r = on.getBoundingClientRect()
    const [w, h] = [tip.offsetWidth, tip.offsetHeight]
    const below = r.bottom + 9 + h < innerHeight - 8 && r.top < innerHeight * 0.7
    tip.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, r.left + r.width / 2 - w / 2))}px`
    tip.style.top = `${below ? r.bottom + 9 : r.top - h - 9}px`
    tip.classList.add('on')
  }
  const aim = (el: EventTarget | null) => {
    const next = el instanceof Element ? el.closest<HTMLElement>('[data-tip]') : null
    if (next === on) return
    hide()
    if (!next || next.closest('.stack')) return
    on = next
    timer = window.setTimeout(show, 350)
  }
  addEventListener('pointerover', (e) => { if (e.pointerType !== 'touch') aim(e.target) })
  document.documentElement.addEventListener('pointerleave', hide)
  addEventListener('focusin', (e) => { if (e.target instanceof Element && e.target.matches(':focus-visible')) aim(e.target) })
  for (const type of ['focusout', 'pointerdown', 'keydown', 'wheel', 'blur']) addEventListener(type, hide, { capture: true, passive: true })
}

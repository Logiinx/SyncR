// The click that ends a drag mustn't also act (open the video or the event under the mouse). Called as the
// drag ends, with the event that ended it; none (Escape, what was held is gone): the button is still down,
// so that click only comes once it's let go.
export function ignoreDragClick(ended?: Event) {
  if (!ended) window.addEventListener('pointerup', ignoreClick, { once: true })
  else if (ended.type === 'pointerup') ignoreClick()
}

function ignoreClick() {
  const swallow = (e: Event) => e.stopPropagation()
  window.addEventListener('click', swallow, { capture: true, once: true })
  window.setTimeout(() => window.removeEventListener('click', swallow, true), 0)
}

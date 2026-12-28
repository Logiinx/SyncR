// Once the page is drawn (two frames), or after 100 ms: a hidden window may get no frames
export function whenDrawn(then: () => void) {
  let done = false
  const once = () => {
    if (!done) then()
    done = true
  }
  requestAnimationFrame(() => requestAnimationFrame(once))
  setTimeout(once, 100)
}

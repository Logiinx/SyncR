// The saved moments' list (moments.html). The page around it only hears that it's ready, which second
// was clicked, or that the list should close.
const tell = (syncrMoment) => parent.postMessage({ syncrMoment }, '*')

function line({ at, time, words, picture }, noWords) {
  const button = document.createElement('button')
  const holder = document.createElement('span')
  holder.className = 'picture'
  if (picture) {
    const image = document.createElement('img')
    image.alt = ''
    image.draggable = false
    image.onerror = () => image.remove() // an empty box
    image.src = picture
    holder.append(image)
  }
  const text = document.createElement('span')
  text.className = words ? 'words' : 'words none'
  text.textContent = words || noWords
  const clock = document.createElement('span')
  clock.className = 'time'
  clock.textContent = time
  button.append(holder, text, clock)
  // Cut with dots: whole on hover
  button.onpointerenter = () => { text.title = text.scrollWidth > text.clientWidth ? words : '' }
  button.onclick = () => tell(at)
  return button
}

fetch('/moments.json', { cache: 'no-store' })
  .then((answer) => answer.json())
  .then(({ items = [], noWords = '', colors = {} }) => {
    for (const [name, color] of Object.entries(colors)) document.documentElement.style.setProperty(name, color)
    document.body.append(...items.map((item) => line(item, noWords)))
    tell('ready')
  })
  .catch((error) => console.error('Moments not shown', error))

addEventListener('contextmenu', (event) => event.preventDefault())
addEventListener('mousedown', (event) => event.preventDefault()) // the keyboard stays with the player
addEventListener('keydown', (event) => { if (event.key === 'Escape') tell('close') })
addEventListener('blur', () => tell('close')) // a click outside the player, once the keyboard was here

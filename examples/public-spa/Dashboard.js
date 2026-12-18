// Repeat the glossary as text so the two JS chunks share enough bytes for this demo.
import raw from './glossary.json?raw'

export function render(target, names) {
  const glossary = JSON.parse(raw)
  const title = document.createElement('h2')
  title.textContent = 'Dashboard · ' + __RELEASE__
  const list = document.createElement('dl')
  for (const name of names) {
    const term = document.createElement('dt')
    term.textContent = name
    const description = document.createElement('dd')
    description.textContent = glossary[name]
    list.append(term, description)
  }
  target.replaceChildren(title, list)
}

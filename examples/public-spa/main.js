import terms from './glossary.json'

const load = document.querySelector('#load')
const dashboard = document.querySelector('#dashboard')
const sizes = document.querySelector('#sizes')
const bytes = n => n.toLocaleString('en-US') + ' B'

function measure() {
  sizes.replaceChildren()
  for (const entry of performance.getEntriesByType('resource')) {
    const match = /\/assets\/(.+?)-[\w-]{8}\.js$/.exec(new URL(entry.name).pathname)
    if (!match) continue
    const row = sizes.insertRow()
    const source = entry.transferSize ? 'Network' : 'Cache'
    for (const value of [match[1], bytes(entry.encodedBodySize), bytes(entry.decodedBodySize), source]) {
      row.insertCell().textContent = value
    }
  }
}

measure()
load.addEventListener('click', async () => {
  load.disabled = true
  try {
    const { render } = await import('./Dashboard.js')
    render(dashboard, Object.keys(terms))
    measure()
    load.textContent = 'Dashboard loaded'
  } catch (error) {
    dashboard.textContent = error.message
    load.disabled = false
  }
})

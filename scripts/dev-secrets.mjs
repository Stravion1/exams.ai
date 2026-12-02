// Copies platform-provided AI_* secrets into .dev.vars before the dev server
// starts.
//
// Why this exists: the Cloudflare dev Worker reads its secrets from .dev.vars
// only (the log line is "Using secrets defined in .dev.vars"). A key added under
// Settings -> Project settings -> Secrets therefore arrives in this shell's
// environment but is invisible to the Worker, and the app keeps reporting "no
// model connected" however many times it is restarted.
//
// Values are never printed, never written anywhere else, and .dev.vars is
// git-ignored, so the key stays out of the repository.
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'

const FILE = new URL('../.dev.vars', import.meta.url).pathname
const KEYS = ['AI_MODEL', 'AI_BASE_URL']

/*
  The key is accepted under any of the names a project secret is likely to be
  given, because the Worker only knows one: AI_API_KEY. A secret saved as
  `examsai` (the vendor key's own name) still has to reach the app.
*/
const KEY_NAMES = ['AI_API_KEY', 'examsai', 'EXAMSAI', 'EXAMSAI_API_KEY', 'OPENAI_API_KEY']

let text = existsSync(FILE) ? readFileSync(FILE, 'utf8') : ''
const changed = []

const apiKey = KEY_NAMES.map((name) => process.env[name]?.trim()).find(Boolean)
if (apiKey) {
  const pattern = /^AI_API_KEY=.*$/m
  const line = `AI_API_KEY=${apiKey}`
  const current = text.match(pattern)?.[0]
  if (current !== line) {
    text = current ? text.replace(pattern, line) : `${text.replace(/\n*$/, '\n')}${line}\n`
    changed.push('AI_API_KEY')
  }
}

for (const key of KEYS) {
  const value = process.env[key]?.trim()
  if (!value) continue
  const line = `${key}=${value}`
  const pattern = new RegExp(`^${key}=.*$`, 'm')
  const current = text.match(pattern)?.[0]
  if (current === line) continue
  text = current ? text.replace(pattern, line) : `${text.replace(/\n*$/, '\n')}${line}\n`
  changed.push(key)
}

if (changed.length) {
  writeFileSync(FILE, text, { mode: 0o600 })
  try {
    chmodSync(FILE, 0o600)
  } catch {
    /* Windows or a read-only mount: the default mode is fine */
  }
  console.log(`dev secrets: copied ${changed.join(', ')} from the environment into .dev.vars`)
} else {
  console.log('dev secrets: no AI_* variables in the environment, using .dev.vars as it is')
}

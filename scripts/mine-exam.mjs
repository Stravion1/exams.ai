// Mines any exam's papers into the bank the app loads, offline.
//
//   bun scripts/mine-exam.mjs --exam jee-main            report only
//   bun scripts/mine-exam.mjs --exam jee-main --write    write public/data/jee-main-*
//   bun scripts/mine-exam.mjs --exam jee-main --write --match "JEE Main 2025"
//
// It reads the PDFs with the same parser the browser uses for uploads
// (src/lib/parsePaper.ts), so a paper mined here parses exactly like a paper a
// student adds by hand. Nothing calls a model: the papers print their answers.
//
// NEET keeps its own miner (`mine-neet.mjs`), which also folds in the PrepWiser
// chapter sets and borrows printed working between them; this script refuses to
// overwrite that bank unless it is told to with --force.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'

import { parsePaper } from '../src/lib/parsePaper.ts'
import { normalisePrompt, promptHash, rankBank } from '../src/lib/archive.ts'

const ROOT = new URL('..', import.meta.url).pathname
const args = process.argv.slice(2)
const valueOf = (name) => {
  const at = args.indexOf(`--${name}`)
  return at === -1 ? null : (args[at + 1] ?? '')
}
const WRITE = args.includes('--write')
const FORCE = args.includes('--force')
const EXAM = valueOf('exam') ?? 'jee-main'
const MATCH = valueOf('match')

const EXAMS = {
  'jee-main': { name: 'JEE Main', subjects: ['Physics', 'Chemistry', 'Mathematics'], questions: 75, files: /jee\s*main|main\s*jee/i },
  'jee-advanced': { name: 'JEE Advanced', subjects: ['Physics', 'Chemistry', 'Mathematics'], questions: 54, files: /jee\s*advanced|advanced\s*jee/i },
  'neet-ug': { name: 'NEET UG', subjects: ['Physics', 'Chemistry', 'Botany', 'Zoology'], questions: 180, files: /^neet/i },
}

const config = EXAMS[EXAM]
if (!config) {
  console.error(`unknown exam "${EXAM}". Try one of: ${Object.keys(EXAMS).join(', ')}`)
  process.exit(1)
}

if (WRITE && EXAM === 'neet-ug' && !FORCE) {
  console.error('NEET has its own miner with the chapter sets folded in: run `bun scripts/mine-neet.mjs --write`.')
  console.error('Pass --force only if you really mean to replace that bank with this one.')
  process.exit(1)
}

/* ---------------------------------------------------------------- */
/* text                                                              */
/* ---------------------------------------------------------------- */

async function textOf(path) {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(path)), useSystemFonts: true }).promise
  const pages = []
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n)
    const content = await page.getTextContent()
    let line = ''
    for (const item of content.items) {
      if (!('str' in item)) continue
      line += item.str
      line += 'hasEOL' in item && item.hasEOL ? '\n' : ' '
    }
    pages.push(line)
    page.cleanup()
  }
  doc.cleanup()
  return pages.join('\n')
}

/* ---------------------------------------------------------------- */
/* pick the papers                                                   */
/* ---------------------------------------------------------------- */

const pdfs = readdirSync(ROOT).filter((f) => f.toLowerCase().endsWith('.pdf'))
const pattern = MATCH ? new RegExp(MATCH, 'i') : config.files
const picked = pdfs.filter((f) => pattern.test(f))

if (!picked.length) {
  console.error(`No PDF in the repo matches ${pattern}. ${config.name} papers with an answer key are needed first.`)
  console.log(`PDFs present: ${pdfs.length}`)
  process.exit(1)
}

const yearOf = (name) => Number(name.match(/(20\d\d)/)?.[1] ?? 0) || null

/* ---------------------------------------------------------------- */
/* mine                                                              */
/* ---------------------------------------------------------------- */

const all = []
console.log(`exam=${EXAM}  papers matched=${picked.length}\n`)

for (const [i, name] of picked.entries()) {
  const text = await textOf(join(ROOT, name))
  const year = yearOf(name)
  const paperId = `${EXAM}-${year ?? 'paper'}-${i}`
  const { questions, format } = parsePaper(text, {
    exam: EXAM,
    subjects: config.subjects,
    questions: config.questions,
    name,
  })
  for (const q of questions) {
    all.push({ ...q, paperId, paperName: name, year, key: promptHash(q.prompt) })
  }
  const bySubject = {}
  for (const q of questions) bySubject[q.subject] = (bySubject[q.subject] ?? 0) + 1
  console.log(`${name.slice(0, 62).padEnd(62)} ${format.padEnd(11)} q=${String(questions.length).padStart(3)}  ${JSON.stringify(bySubject)}`)
}

if (!all.length) {
  console.error('\nNo question was recognised. The papers are not in a layout the parser knows.')
  process.exit(1)
}

/* ---------------------------------------------------------------- */
/* borrow printed working, and flag keys that disagree               */
/* ---------------------------------------------------------------- */

const byKey = new Map()
for (const q of all) {
  const group = byKey.get(q.key) ?? []
  group.push(q)
  byKey.set(q.key, group)
}

let shared = 0
let conflicts = 0
for (const group of byKey.values()) {
  const source = group.find((q) => q.why)
  if (source) {
    for (const q of group) {
      if (q.why) continue
      q.why = source.why
      q.whySource = 'shared'
      q.whyFromPaper = source.paperId
      shared++
    }
  }
  // The same question printed with a different key: keep both, flag both.
  for (const a of group) {
    for (const b of group) {
      if (a === b || a.answer === b.answer) continue
      const theirs = b.options[b.answer] ?? ''
      if (!theirs || a.keyConflict) continue
      a.keyConflict = theirs
      conflicts++
      break
    }
  }
}

const topics = new Map()
for (const q of all) {
  if (!q.topic) continue
  const row = topics.get(q.topic) ?? { topic: q.topic, questions: 0, years: new Set(), first: 9999, latest: 0 }
  row.questions++
  if (q.year) {
    row.years.add(q.year)
    row.first = Math.min(row.first, q.year)
    row.latest = Math.max(row.latest, q.year)
  }
  topics.set(q.topic, row)
}
const chapters = [...topics.values()].map((t) => ({
  topic: t.topic,
  questions: t.questions,
  years: t.years.size,
  first: t.first,
  latest: t.latest,
}))
const named = all.filter((q) => q.topic).length

console.log(`\nquestions: ${all.length}`)
console.log(`printed working: ${all.filter((q) => q.why).length} (${shared} borrowed from another paper)`)
console.log(`disputed keys: ${conflicts}`)
console.log(`with a chapter name: ${named} of ${all.length}`)
console.log(`groups after near-duplicate merging: ${rankBank(all).length}`)
if (!chapters.length) {
  console.log('\nnote: no question carried a chapter name, so the chapter analysis will show one unnamed bucket.')
  console.log('chapter-set papers, or a paper that prints its chapter beside each question, fill that in.')
}

if (!WRITE) {
  console.log('\nreport only. Add --write to publish this bank to public/data.')
  process.exit(0)
}

/* ---------------------------------------------------------------- */
/* write the compact bank the app loads                              */
/* ---------------------------------------------------------------- */

mkdirSync(join(ROOT, 'public/data'), { recursive: true })

const paperIndex = new Map()
const papers = []
for (const q of all) {
  if (paperIndex.has(q.paperId)) continue
  paperIndex.set(q.paperId, papers.length)
  papers.push([q.paperId, q.year ?? null, q.paperName])
}

const rows = all.map((q) => {
  const row = [paperIndex.get(q.paperId), q.subject, q.topic, q.prompt, q.options, q.answer]
  if (q.why) {
    row.push(q.why)
    if (q.whySource === 'shared') row.push(1, paperIndex.get(q.whyFromPaper) ?? 0)
  }
  return row
})

const keyConflicts = {}
all.forEach((q, i) => {
  if (q.keyConflict) keyConflicts[i] = q.keyConflict
})

const json = JSON.stringify({ v: 1, papers, rows, conflicts: keyConflicts })
const plain = join(ROOT, `public/data/${EXAM}-bank.json`)
const gz = join(ROOT, `public/data/${EXAM}-bank.jsonz`)
writeFileSync(plain, json)
writeFileSync(gz, Bun.gzipSync(json, { level: 9 }))
writeFileSync(join(ROOT, `public/data/${EXAM}-topics.json`), JSON.stringify(chapters))

const kb = (n) => `${(n / 1024).toFixed(0)} KB`
console.log(`\nwrote ${EXAM}-bank.json ${kb(json.length)} (fetch uses ${kb(readFileSync(gz).length)} gzipped),`)
console.log(`  ${all.length} questions in ${papers.length} papers, ${chapters.length} chapter names, ${Object.keys(keyConflicts).length} disputed keys.`)
console.log(`  The ${config.name} page loads it on next visit.`)

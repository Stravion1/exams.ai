// Mines the NEET papers pushed to the repo into a question bank, offline.
//   bun scripts/mine-neet.mjs            report only
//   bun scripts/mine-neet.mjs --write    also write public/data/neet-*
//
// The reading of each paper is src/lib/parsePaper.ts — the same parser the
// browser runs when a student uploads their own paper — so one set of rules
// covers both the shipped bank and an upload. What stays here is the work that
// needs every paper at once: printed working lent between papers, chapter names
// taken from the chapter sets, and the two answer keys cross-checked.
import { readdirSync } from 'node:fs'
import { join } from 'node:path'

import { normalisePrompt, promptHash, rankBank, similarity } from '../src/lib/archive.ts'
import { parseChapterSet, parseFullPaper } from '../src/lib/parsePaper.ts'
import { pdfText } from './pdf-text.mjs'
import { writeBank } from './write-bank.mjs'

const WRITE = process.argv.includes('--write')
const ROOT = new URL('..', import.meta.url).pathname
const NEET = { exam: 'neet-ug', subjects: ['Physics', 'Chemistry', 'Biology'] }

/* ---------------------------------------------------------------- */
/* the papers in the repo                                            */
/* ---------------------------------------------------------------- */

const FILES = readdirSync(ROOT).filter((f) => f.toLowerCase().endsWith('.pdf'))
const fullPapers = FILES.filter((f) => /^NEET\s+(UG\s+)?20\d\d.*Question Paper/i.test(f))
const prepwiser = FILES.filter((f) => /^PrepWiser_.+_NEET-PYQs\.pdf$/i.test(f))

const yearOf = (name) => Number(name.match(/(20\d\d)/)?.[1] ?? 0) || null

console.log(`pdfs=${FILES.length} fullPapers=${fullPapers.length} chapterSets=${prepwiser.length}\n`)

/* ---------------------------------------------------------------- */
/* mine                                                              */
/* ---------------------------------------------------------------- */

const bank = []
for (const name of fullPapers) {
  const text = await pdfText(join(ROOT, name))
  const year = yearOf(name)
  const paperId = `neet-${year}-full`
  const questions = parseFullPaper(text, NEET).map((q) => ({
    ...q,
    paperId,
    paperName: name,
    year,
    key: promptHash(q.prompt),
  }))
  bank.push(...questions)
  const subs = {}
  for (const q of questions) subs[q.subject] = (subs[q.subject] ?? 0) + 1
  console.log(`${name.slice(0, 58).padEnd(58)} q=${String(questions.length).padStart(3)}  ${JSON.stringify(subs)}`)
}

console.log(`\nfull papers: ${bank.length} questions`)

const chapterStats = new Map()
const chapterBank = []
for (const name of prepwiser) {
  const text = await pdfText(join(ROOT, name))
  const topic = name.replace(/^PrepWiser_/i, '').replace(/_NEET-PYQs\.pdf$/i, '').replace(/-/g, ' ')
  const paperId = `prepwiser-${topic.replace(/\s+/g, '-').toLowerCase()}`
  const questions = parseChapterSet(text, { ...NEET, name }).map((q) => ({
    ...q,
    paperId,
    paperName: name,
    year: q.year ?? null,
    key: promptHash(q.prompt),
  }))
  chapterBank.push(...questions)
  const years = new Set(questions.map((q) => q.year).filter(Boolean))
  chapterStats.set(topic, {
    topic,
    questions: questions.length,
    years: years.size,
    latest: Math.max(0, ...years),
    first: Math.min(9999, ...years),
  })
}

const chapters = [...chapterStats.values()].sort((a, b) => b.questions - a.questions)
console.log(`chapter sets: ${chapterBank.length} questions across ${chapters.length} chapters`)
console.log('\ntop chapters by PYQ count:')
for (const c of chapters.slice(0, 12)) console.log(`  ${String(c.questions).padStart(3)}  ${c.first}-${c.latest}  ${c.topic}`)

/* Repeats by exam year: the same stem printed in more than one NEET sitting. */
const all = [...bank, ...chapterBank]

/* ---------------------------------------------------------------- */
/* lend printed working between papers                               */
/* ---------------------------------------------------------------- */

/*
  Explanations come from two places in these PDFs. The four full papers print
  their working; the chapter sets print only an answer key, but they repeat the
  full papers' questions for 2022-2025, so those questions can borrow the
  working from the paper that printed it. Every borrowed one is marked, and the
  UI names the paper it came from.
*/
const flatText = (s) => (s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')
const sameOptions = (a, b) => {
  const A = new Set(a.options.map(flatText))
  const B = new Set(b.options.map(flatText))
  let shared = 0
  for (const x of A) if (x && B.has(x)) shared++
  return shared >= 3
}

for (const q of all) if (q.why) q.whySource = 'printed'

const donors = all.filter((q) => q.why)
const donorIndex = new Map()
for (let i = 0; i < donors.length; i++) {
  for (const w of new Set(normalisePrompt(donors[i].prompt).split(' ').filter(Boolean))) {
    if (w.length < 6) continue
    const list = donorIndex.get(w)
    if (list) list.push(i)
    else donorIndex.set(w, [i])
  }
}

let inherited = 0
for (const q of all) {
  if (q.why) continue
  const tokens = new Set(normalisePrompt(q.prompt).split(' ').filter(Boolean))
  const candidates = new Set()
  for (const w of tokens) {
    if (w.length < 6) continue
    for (const i of donorIndex.get(w) ?? []) candidates.add(i)
  }

  let best = null
  let bestSim = 0
  for (const i of candidates) {
    const donor = donors[i]
    if (donor.paperId === q.paperId) continue
    const sim = similarity(q.prompt, donor.prompt)
    // Near-identical wording plus three of four options is the same question;
    // anything looser risks attaching working that does not answer this stem.
    if (sim < 0.9 || sim <= bestSim || !sameOptions(q, donor)) continue
    best = donor
    bestSim = sim
  }

  if (best) {
    q.why = best.why
    q.whySource = 'shared'
    q.whyFromPaper = best.paperId
    inherited++
  }
}

console.log(`explanations: ${donors.length} printed in the papers, ${inherited} borrowed from the same question in another paper`)

/* ---------------------------------------------------------------- */
/* lend chapter names from the chapter sets                          */
/* ---------------------------------------------------------------- */

/*
  The full papers never name a chapter; the chapter sets do. Without this the
  mock test's chapter analysis collapses into one "unclassified" bucket, so a
  full-paper question borrows the chapter of the same question in a set.
*/
const topicDonors = all.filter((q) => q.topic)
const topicIndex = new Map()
for (let i = 0; i < topicDonors.length; i++) {
  for (const w of new Set(normalisePrompt(topicDonors[i].prompt).split(' ').filter(Boolean))) {
    if (w.length < 6) continue
    const list = topicIndex.get(w)
    if (list) list.push(i)
    else topicIndex.set(w, [i])
  }
}

let taggedChapters = 0
for (const q of all) {
  if (q.topic) continue
  const tokens = new Set(normalisePrompt(q.prompt).split(' ').filter(Boolean))
  const candidates = new Set()
  for (const w of tokens) {
    if (w.length < 6) continue
    for (const i of topicIndex.get(w) ?? []) candidates.add(i)
  }

  let best = null
  let bestSim = 0
  for (const i of candidates) {
    const donor = topicDonors[i]
    if (donor.subject !== q.subject) continue
    const sim = similarity(q.prompt, donor.prompt)
    if (sim < 0.85 || sim <= bestSim) continue
    best = donor
    bestSim = sim
  }

  if (best) {
    q.topic = best.topic
    taggedChapters++
  }
}

const stillUnclassified = all.filter((q) => !q.topic).length
console.log(`chapters: ${taggedChapters} full-paper questions took a chapter from a matching set, ${stillUnclassified} still unnamed`)

/* ---------------------------------------------------------------- */
/* cross-check the two answer keys                                   */
/* ---------------------------------------------------------------- */

/*
  The same question printed in a full paper and in a chapter set gives two
  independent answer keys. Where they disagree one of them is wrong, and there
  is no way to tell which from these files alone, so both are flagged rather
  than one being silently trusted.
*/
const keyText = (s) => (s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')

/** Dice coefficient over character pairs: catches "sp2 hybridised" vs "hybridised". */
function charSimilarity(a, b) {
  if (a === b) return 1
  if (a.length < 2 || b.length < 2) return a === b ? 1 : 0
  const pairs = (s) => {
    const out = new Map()
    for (let i = 0; i < s.length - 1; i++) {
      const p = s.slice(i, i + 2)
      out.set(p, (out.get(p) ?? 0) + 1)
    }
    return out
  }
  const A = pairs(a)
  const B = pairs(b)
  let shared = 0
  for (const [p, n] of A) shared += Math.min(n, B.get(p) ?? 0)
  return (2 * shared) / ((a.length - 1) + (b.length - 1))
}

/**
 * Same answer, worded differently, is not a disagreement. "DNA fingerprinting"
 * against "both genetic mapping and DNA fingerprinting" is one, though: that
 * is a different claim, not a different spelling.
 */
const sameKeyText = (a, b) => {
  const A = keyText(a)
  const B = keyText(b)
  if (!A || !B) return false
  if (A === B) return true
  return charSimilarity(A, B) >= 0.85
}

const setQuestions = all.filter((q) => !q.paperId.endsWith('-full'))
const setIndex = new Map()
for (let i = 0; i < setQuestions.length; i++) {
  for (const w of new Set(normalisePrompt(setQuestions[i].prompt).split(' ').filter(Boolean))) {
    if (w.length < 6) continue
    const list = setIndex.get(w)
    if (list) list.push(i)
    else setIndex.set(w, [i])
  }
}

let keyConflicts = 0
for (const q of all) {
  if (!q.paperId.endsWith('-full')) continue
  const tokens = new Set(normalisePrompt(q.prompt).split(' ').filter(Boolean))
  const candidates = new Set()
  for (const w of tokens) {
    if (w.length < 6) continue
    for (const i of setIndex.get(w) ?? []) candidates.add(i)
  }

  let best = null
  let bestSim = 0
  for (const i of candidates) {
    const other = setQuestions[i]
    if (other.subject !== q.subject) continue
    const otherTokens = new Set(normalisePrompt(other.prompt).split(' ').filter(Boolean))
    let shared = 0
    for (const w of tokens) if (otherTokens.has(w)) shared++
    if (shared < 2) continue
    const sim = shared / (tokens.size + otherTokens.size - shared)
    if (sim < 0.9 || sim <= bestSim) continue
    const mine = new Set(q.options.map(keyText))
    const theirs = new Set(other.options.map(keyText))
    let sameOptions = 0
    for (const option of mine) if (option && theirs.has(option)) sameOptions++
    if (sameOptions < 3) continue
    best = other
    bestSim = sim
  }

  if (!best) continue
  const mine = q.options[q.answer] ?? ''
  const theirs = best.options[best.answer] ?? ''
  // Same position marked, and the option at that position reads the same: agreed.
  const sameSlot = q.answer === best.answer && keyText(mine) === keyText(theirs)
  if (sameSlot || sameKeyText(mine, theirs)) continue
  q.keyConflict = theirs
  best.keyConflict = mine
  keyConflicts++
}

console.log(`answer keys: ${keyConflicts} questions where the paper and the chapter set disagree`)

/* ---------------------------------------------------------------- */
/* report                                                           */
/* ---------------------------------------------------------------- */

const byKey = new Map()
for (const q of all) {
  const k = q.key || promptHash(q.prompt)
  if (!byKey.has(k)) byKey.set(k, { years: new Set(), papers: new Set(), q })
  const g = byKey.get(k)
  if (q.year) g.years.add(q.year)
  g.papers.add(q.paperId)
}
const acrossYears = [...byKey.values()].filter((g) => g.years.size > 1).sort((a, b) => b.years.size - a.years.size)
console.log(`\nquestions printed in more than one exam year: ${acrossYears.length}`)
for (const g of acrossYears.slice(0, 5)) {
  console.log(`  ${g.years.size} years (${[...g.years].sort().join(', ')})  ${g.q.prompt.slice(0, 88)}`)
}

/*
  Near-duplicates are what actually recur in NEET: the same idea with different
  numbers. Use the app's own grouping so the report matches what students see.
*/
const rows = rankBank(all)
const repeated = rows.filter((r) => r.repeats > 1)
console.log(`\ngroups after near-duplicate merging: ${rows.length}`)
console.log(`questions that repeat across papers: ${repeated.length}`)
for (const r of repeated.slice(0, 5)) {
  console.log(`  x${r.repeats} [${r.papers.map((p) => p.year ?? '?').join(', ')}] ${r.question.prompt.slice(0, 80)}`)
}

const bySubject = {}
for (const q of all) bySubject[q.subject] = (bySubject[q.subject] ?? 0) + 1
console.log(`subjects: ${JSON.stringify(bySubject)}`)
console.log(`readable solutions: ${all.filter((q) => q.why).length} of ${all.length}`)

if (!WRITE) {
  console.log('\nreport only. Add --write to publish this bank to public/data.')
  process.exit(0)
}

const stats = writeBank('neet', all, chapters)
const kb = (n) => (n / 1024).toFixed(0)
console.log(
  `\nwrote neet-bank.json ${kb(stats.bytes)} KB (fetch uses ${kb(stats.gz)} KB gzipped), ` +
    `${stats.questions} questions in ${stats.papers} papers, and neet-topics.json (${stats.chapters}).`,
)
console.log(`disputed keys written: ${stats.conflicts}`)

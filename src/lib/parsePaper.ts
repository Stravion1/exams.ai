/*
  Read questions out of an uploaded paper with no model at all.

  This is the same parser that mined the shipped bank (scripts/mine-neet.mjs),
  moved into the browser so a student can add their own paper and practise from
  it without an AI key, an account or a network call. Two layouts are known:

    full papers    "Question 12: stem  Options: (1) .. (2) ..  Answer: (2)
                    Solution: ..."   — the shape of the NEET solution PDFs
    chapter sets   Q-lines with a trailing answer key — the PrepWiser PDFs

  Anything else returns no questions, and the app then either uses a model (when
  one is connected) or says plainly that the layout was not recognised.
*/

import { normalisePrompt, promptHash } from './archive'

export type ParsedQuestion = {
  subject: string
  topic: string
  prompt: string
  options: string[]
  answer: number
  why: string
  /** The sitting a chapter set prints beside the question, when it prints one. */
  year?: number | null
}

export type ParseFormat = 'full-paper' | 'chapter-set' | 'none'

export type ParseOptions = {
  exam: string
  subjects: string[]
  /** File name, used to name the chapter for a chapter-set upload. */
  name?: string
}

export type ParseResult = { questions: ParsedQuestion[]; format: ParseFormat }

const tidy = (s: string) =>
  s
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, ' ')
    .trim()

/** Word-for-word the mining rules, so an uploaded paper parses like the shipped one. */
function readable(s: string) {
  if (s.length < 40) return false
  if (/\b[a-z]\b(\s+\b[a-z]\b){2,}/i.test(s)) return false
  if (/[a-z]{3,}(?:\s+[a-z]{3,}){3,}/i.test(s)) return true
  const words = s.split(/\s+/).filter((w) => /[a-z]{3,}/i.test(w))
  const letters = (s.match(/[a-z]/gi) ?? []).length
  return words.length >= 6 && letters / (s.replace(/\s/g, '').length || 1) > 0.55
}

const FURNITURE = [
  /Practise\s+.{0,80}?online with instant answer checking/i,
  /prepwiser\.in\/neet\/(learn|questions)/i,
  /PrepWiser\s*·/i,
  /PrepWiser\.?$/i,
  /\bAnswer keys?:/i,
  /\bAnswers? follow\b/i,
  /\bStep-by-step solution\b/i,
  /\bRe-?NEET\b.*$/i,
  /\bNEET\s+\d{4}\b.*$/i,
  /\b\d{1,2}\s*\/\s*\d{1,2}\s*$/,
]

function cleanOption(s: string) {
  let out = s
  let changed = true
  while (changed) {
    changed = false
    for (const re of FURNITURE) {
      const at = out.search(re)
      if (at >= 0) {
        out = out.slice(0, at)
        changed = true
      }
    }
  }
  return tidy(out).replace(/[›>]+$/, '').trim()
}

const JUNK_OPTION = /^(and|or|only|both|none|all|is|are|the|of|in|to|,|\.|;|:|-|—|\(|\))$/i

const usableOptions = (options: string[]) =>
  options.length === 4 && options.every((o) => o.trim().length >= 1 && !JUNK_OPTION.test(o.trim()))

function cleanBody(s: string, cap: number) {
  const out = tidy(s).split(/(?<=[a-z0-9]) /i).join(' ')
  const kept = out.replace(/\s+/g, ' ').trim()
  return kept.length > cap ? `${kept.slice(0, cap).trimEnd()}…` : kept
}

const STYLES = [
  { style: 'digit', re: /\(\s*([1-6])\s*\)/g, value: (m: RegExpMatchArray) => Number(m[1]) },
  { style: 'letter', re: /\(\s*([a-fA-F])\s*\)/g, value: (m: RegExpMatchArray) => m[1].toLowerCase().charCodeAt(0) - 96 },
]

type Mark = { index: number; end: number; value: number }

/** A real printed option marker is indented or starts a line, then has a gap. */
function printedMarker(seg: string, m: Mark) {
  const before = seg.slice(Math.max(0, m.index - 4), m.index)
  const after = seg.slice(m.end, m.end + 4)
  const startsLine = m.index === 0 || /(^|\n)[ \t]*$/.test(before)
  const leads = startsLine || /\s{2,}$/.test(before)
  const gaps = /^[ \t]{2,}/.test(after) || after === '' || /^\s*$/.test(after) || /^\n/.test(after)
  return leads && gaps
}

function runOfFour(seg: string, marks: Mark[], style: string) {
  for (let i = 0; i + 3 < marks.length; i++) {
    const run = marks.slice(i, i + 4)
    if (!run.every((m, k) => m.value === k + 1)) continue
    const slices = run.map((m, k) => tidy(seg.slice(m.end, k === 3 ? seg.length : run[k + 1].index)))
    if (!slices.every((s) => s.length > 0)) continue
    return { at: run[0].index, options: slices, style }
  }
  return null
}

function findOptions(seg: string): { at: number; options: string[]; style: string } {
  for (const filter of [true, false]) {
    let best: { at: number; options: string[]; style: string } | null = null
    for (const { style, re, value } of STYLES) {
      const marks: Mark[] = [...seg.matchAll(re)]
        .map((m) => ({ index: m.index ?? 0, end: (m.index ?? 0) + m[0].length, value: value(m) }))
        .filter((m) => !filter || printedMarker(seg, m))
      const found = runOfFour(seg, marks, style)
      if (found && (!best || found.at < best.at)) best = found
    }
    if (best) return best
  }
  return { at: -1, options: [], style: 'digit' }
}

const answerIndex = (token: string) => {
  const t = token.trim().toLowerCase()
  if (/^[a-f]$/.test(t)) return t.charCodeAt(0) - 97
  const n = Number(t)
  return Number.isInteger(n) && n >= 1 && n <= 6 ? n - 1 : -1
}

/* ---------------------------------------------------------------- */
/* NEET's chapter names, to give a chapter-set upload a real subject */
/* ---------------------------------------------------------------- */

const PHYSICS = ['Alternating Current', 'Atoms', 'Current Electricity', 'Dual Nature of Radiation and Matter', 'Electric Charges and Fields', 'Electromagnetic Induction', 'Electromagnetic Waves', 'Electrostatic Potential and Capacitance', 'Gravitation', 'Kinetic Theory', 'Laws of Motion', 'Magnetism and Matter', 'Mechanical Properties of Fluids', 'Motion in a Plane', 'Motion in a Straight Line', 'Moving Charges and Magnetism', 'Nuclei', 'Oscillations', 'Ray Optics and Optical Instruments', 'Semiconductor Electronics', 'System of Particles and Rotational Motion', 'Thermal Properties of Matter', 'Units and Measurements', 'Wave Optics', 'Waves', 'Work Energy and Power']

const CHEMISTRY = ['Alcohols Phenols and Ethers', 'Aldehydes Ketones and Carboxylic Acids', 'Amines', 'Chemical Bonding and Molecular Structure', 'Chemical Kinetics', 'Classification of Elements and Periodicity in Properties', 'Coordination Compounds', 'Electrochemistry', 'Equilibrium', 'Haloalkanes and Haloarenes', 'Hydrocarbons', 'Organic Chemistry Some Basic Principles and Techniques', 'Redox Reactions', 'Solutions', 'Some Basic Concepts of Chemistry', 'Structure of Atom', 'The d and f Block Elements', 'Thermodynamics', 'p Block Elements']

const SUBJECT_OF_TOPIC: Record<string, string> = Object.fromEntries([
  ...PHYSICS.map((t) => [t.toLowerCase(), 'Physics']),
  ...CHEMISTRY.map((t) => [t.toLowerCase(), 'Chemistry']),
])

/* ---------------------------------------------------------------- */
/* Subject of question n                                              */
/* ---------------------------------------------------------------- */

function subjectFor(opts: ParseOptions, n: number, total: number) {
  if (opts.exam === 'neet-ug') {
    // NEET is 50/50/100 until 2024, 45/45/90 from 2025, always in this order.
    const cut = total <= 180 ? 45 : 50
    return n <= cut ? 'Physics' : n <= cut * 2 ? 'Chemistry' : 'Biology'
  }
  if (opts.subjects.length === 3 && total > 0) {
    const per = Math.ceil(total / 3)
    return opts.subjects[Math.min(2, Math.max(0, Math.floor((n - 1) / per)))]
  }
  return opts.subjects[0] ?? 'General'
}

/* ---------------------------------------------------------------- */
/* Full papers                                                       */
/* ---------------------------------------------------------------- */

export function parseFullPaper(text: string, opts: ParseOptions): ParsedQuestion[] {
  const starts = [...text.matchAll(/Question\s+(\d+)\s*:/g)]
  if (!starts.length) return []
  /*
    The paper's own numbering decides the subject split, not the exam's usual
    count: JEE Main prints 75 questions in some sessions and 90 in others, and
    NEET 200 until 2024 and 180 since. Trusting a fixed count put the last five
    Physics questions of a 90-question JEE paper into Chemistry.
  */
  const total = Math.max(...starts.map((m) => Number(m[1])))
  const questions: ParsedQuestion[] = []
  const seen = new Set<string>()

  for (let i = 0; i < starts.length; i++) {
    const from = starts[i].index ?? 0
    const to = i + 1 < starts.length ? (starts[i + 1].index ?? text.length) : text.length
    const block = text.slice(from, to)

    const answerAt = block.search(/\bAnswer\s*:\s*\(/i)
    const answerToken = block.match(/\bAnswer\s*:\s*\(([^)]{1,6})\)/i)?.[1]
    const solutionAt = block.search(/\bSolution\s*:/i)
    const optionsAt = block.search(/\bOptions?\s*:/i)
    if (answerAt === -1 || !answerToken) continue

    const stemEnd = optionsAt > -1 && optionsAt < answerAt ? optionsAt : answerAt
    const stem = tidy(block.slice(block.indexOf(':') + 1, stemEnd))
    if (normalisePrompt(stem).length < 12) continue
    if (stem.includes('|')) continue

    const { options: rawOptions, style } = findOptions(optionsAt > -1 ? block.slice(optionsAt, answerAt) : '')
    const options = rawOptions.map(cleanOption)
    const answer = style === 'digit' && /^\d$/.test(answerToken.trim()) ? Number(answerToken) - 1 : answerIndex(answerToken)

    if (!usableOptions(options) || answer < 0 || answer >= options.length) continue

    const rawWhy =
      solutionAt > -1 && solutionAt < block.length ? cleanBody(block.slice(solutionAt + block.slice(solutionAt).indexOf(':') + 1), 700) : ''
    const why = readable(rawWhy) ? rawWhy : ''

    const key = promptHash(stem)
    if (seen.has(key)) continue
    seen.add(key)

    const n = Number(starts[i][1])
    questions.push({ subject: subjectFor(opts, n, total), topic: '', prompt: stem, options, answer, why })
  }
  return questions
}

/* ---------------------------------------------------------------- */
/* Chapter sets (PrepWiser layout)                                   */
/* ---------------------------------------------------------------- */

function topicFromName(name: string) {
  const m = name.match(/^PrepWiser_(.+?)_NEET-PYQs?\.pdf$/i)
  if (!m) return ''
  return m[1].replace(/-/g, ' ')
}

export function parseChapterSet(text: string, opts: ParseOptions): ParsedQuestion[] {
  if (!/Answers? follow/i.test(text)) return []
  const keyText = text.slice(Math.max(0, text.search(/Answers? follow/i)))
  const answers = new Map<number, number>()
  for (const m of keyText.matchAll(/(\d{1,3})\.\s*(\d)\b/g)) {
    const n = Number(m[1])
    if (!answers.has(n)) answers.set(n, Number(m[2]) - 1)
  }

  const heads = [...text.matchAll(/Q(\d+)\s+[^,\n]{2,60}?,?\s*Q(\d+)\s+Step-by-step solution/g)]
  const topic = topicFromName(opts.name ?? '')
  // Every NEET chapter that is not Physics or Chemistry is Biology, which is
  // how the shipped bank labels it; other exams fall back to their first subject.
  const subject = SUBJECT_OF_TOPIC[topic.toLowerCase()] ?? (opts.exam === 'neet-ug' ? 'Biology' : (opts.subjects[0] ?? 'General'))
  const questions: ParsedQuestion[] = []
  const seen = new Set<string>()

  for (let i = 0; i < heads.length; i++) {
    const h = heads[i]
    const from = (h.index ?? 0) + h[0].length
    const to = i + 1 < heads.length ? (heads[i + 1].index ?? text.length) : text.length
    const body = text.slice(from, to)

    const answer = answers.get(Number(h[1]))
    if (answer === undefined) continue

    const slug = body.match(/prepwiser\.in\/neet\/questions\/([a-z0-9-]+)/i)?.[1] ?? ''
    const year = Number(slug.match(/neet-(\d{4})/)?.[1] ?? 0) || null
    const urlEnd = body.match(/prepwiser\.in\/neet\/questions\/\S+/i)
    const inner = urlEnd ? body.slice((urlEnd.index ?? 0) + urlEnd[0].length) : body
    const { options: rawOptions, at } = findOptions(inner)
    const options = rawOptions.map(cleanOption)
    const stem = tidy(at > -1 ? inner.slice(0, at) : inner).replace(/^[›>\s]+/, '')
    if (normalisePrompt(stem).length < 12) continue
    if (stem.includes('|')) continue
    if (!usableOptions(options) || answer < 0 || answer >= options.length) continue

    const key = promptHash(stem)
    if (seen.has(key)) continue
    seen.add(key)
    questions.push({ subject, topic, prompt: stem, options, answer, why: '', year })
  }
  return questions
}

/* ---------------------------------------------------------------- */
/* Entry point                                                       */
/* ---------------------------------------------------------------- */

/**
 * Read every complete question out of one paper's text, offline. Returns an
 * empty list and format 'none' when the layout is not one this parser knows.
 */
export function parsePaper(text: string, opts: ParseOptions): ParseResult {
  if (!text.trim()) return { questions: [], format: 'none' }
  const full = parseFullPaper(text, opts)
  if (full.length >= 3) return { questions: full, format: 'full-paper' }
  const chapters = parseChapterSet(text, opts)
  if (chapters.length >= 3) return { questions: chapters, format: 'chapter-set' }
  return { questions: [], format: 'none' }
}

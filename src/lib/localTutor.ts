/*
  The local tutor: an answer built from the exam's own data, with no model call
  and no network. It runs in the browser, so the Ask tab answers instantly and
  still works with no AI_API_KEY configured.

  It answers five kinds of question, all from the mined bank plus the paper
  pattern:
    a question it can find in the bank  → the keyed option and the printed working
    a chapter by name                   → how often it is asked, and its best questions
    repeats / "most important"           → questions seen in more than one sitting
    the paper pattern                    → subjects, count, time, marks, marking
    a revision plan                      → chapters ordered by how often they come back

  When a model is connected it is handed this answer as evidence and asked to
  teach it better, so the student never gets a model invention in place of the
  paper's own key.
*/

import { normalisePrompt, similarity } from './archive'

export type TutorPattern = {
  questions: number | null
  minutes: number | null
  marks: number | null
  negative: string
}

export type TutorExam = {
  name: string
  short: string
  authority: string
  about: string
  stages: string[]
  subjects: string[]
  pattern: TutorPattern
  years: number[]
}

/** One bank question, in the shape the tutor reads it. */
export type TutorQuestion = {
  prompt: string
  options: string[]
  answer: number
  why: string
  subject: string
  topic: string
  paperName: string
  year: number | null
  /** Distinct sittings the question appeared in. */
  repeats: number
  years: (number | null)[]
  /** The other answer a second source gives, when two papers disagree. */
  disputed?: string
}

/** One chapter's record, derived from the same rows the bank shows. */
export type TutorChapter = {
  topic: string
  subject: string
  questions: number
  /** Sittings the chapter appeared in. */
  years: number
  first: number
  latest: number
}

/** A chapter the student has actually missed in practice. */
export type TutorWeak = { chapter: string; subject: string; missed: number; asked: number }

export type TutorContext = {
  exam: TutorExam
  total: number
  chapters: TutorChapter[]
  questions: TutorQuestion[]
  weak: TutorWeak[]
  /** Questions left out of practice because two sources disagree on the key. */
  disputed: number
}

export type TutorKind = 'question' | 'chapter' | 'repeat' | 'pattern' | 'plan' | 'overview'

export type TutorAnswer = {
  kind: TutorKind
  text: string
  /** Short follow-ups the Ask tab can offer as chips. */
  suggestions: string[]
}

const LETTER = (i: number) => String.fromCharCode(65 + i)

/** The label given to questions whose paper never names a chapter. */
export const UNNAMED_CHAPTER = 'Chapter not named in the paper'

/** True for the bucket of questions whose paper never named a chapter. */
export function isUnnamedChapter(c: TutorChapter) {
  return c.topic === UNNAMED_CHAPTER || !c.topic.trim()
}

/** Hardest-working chapters first, with the unnamed bucket always last. */
export function rankChapters(chapters: TutorChapter[]): TutorChapter[] {
  return [...chapters].sort((a, b) => {
    const unnamed = Number(isUnnamedChapter(a)) - Number(isUnnamedChapter(b))
    if (unnamed) return unnamed
    return b.years - a.years || b.questions - a.questions
  })
}

const tokensOf = (s: string) => new Set(normalisePrompt(s).split(' ').filter(Boolean))

const list = (items: string[]) => items.filter(Boolean).join(', ')

function yearsLabel(years: (number | null)[]) {
  const known = years.filter((y): y is number => typeof y === 'number' && y > 1990).sort((a, b) => b - a)
  const unique = [...new Set(known)]
  if (!unique.length) return ''
  return unique.length === 1 ? String(unique[0]) : `${unique[unique.length - 1]} to ${unique[0]}`
}

/* ---------------------------------------------------------------- */
/* The paper itself                                                  */
/* ---------------------------------------------------------------- */

export function patternFacts(exam: TutorExam): string[] {
  const { questions, minutes, marks, negative } = exam.pattern
  const facts: string[] = []
  facts.push(`Subjects: ${exam.subjects.join(', ')}.`)
  if (questions && minutes) facts.push(`${questions} questions in ${minutes} minutes${marks ? `, ${marks} marks` : ''}.`)
  else facts.push(`The paper pattern changes each year, so there is no fixed question count.`)
  facts.push(negative ? `Marking: ${negative}.` : `No negative marking.`)
  facts.push(`Stages: ${exam.stages.join(' → ')}. Conducted by ${exam.authority}.`)
  return facts
}

function patternAnswer(ctx: TutorContext): TutorAnswer {
  const { exam } = ctx
  const lines: string[] = []
  const { questions, minutes, marks, negative } = exam.pattern
  lines.push(
    questions && minutes
      ? `**${exam.name}: ${questions} questions in ${minutes} minutes${marks ? `, out of ${marks} marks` : ''}.**`
      : `**${exam.name} has no fixed paper pattern.**`,
  )
  if (marks && questions) lines.push(`That is ${(marks / questions).toFixed(0)} marks per question.`)
  if (negative) lines.push(`Marking: ${negative} — leaving a question blank costs nothing.`)
  else lines.push(`There is no negative marking.`)
  lines.push(`Subjects: ${exam.subjects.join(', ')}.`)
  lines.push(`Stages: ${exam.stages.join(' → ')}. Conducted by ${exam.authority}.`)
  if (ctx.total) lines.push(`The bank holds **${ctx.total.toLocaleString()}** questions across ${ctx.chapters.length} chapters for this exam.`)
  return {
    kind: 'pattern',
    text: lines.join('\n\n'),
    suggestions: ['Which chapter should I study first?', 'Which questions repeat most?', 'Make me a one-week revision plan'],
  }
}

/* ---------------------------------------------------------------- */
/* Which chapter is named?                                           */
/* ---------------------------------------------------------------- */

function chapterInQuery(query: string, chapters: TutorChapter[]): TutorChapter[] {
  const q = ` ${query.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim()} `
  const hits = new Map<string, TutorChapter[]>()
  for (const c of chapters) {
    const topic = c.topic.toLowerCase()
    if (topic.length < 4) continue
    // "thermodynamics", "laws of motion" and "p block elements" all match this way.
    const named = q.includes(` ${topic} `) || q.includes(` ${topic}s `) || q.includes(topic.replace(/\s+/g, ' '))
    if (!named) continue
    const group = hits.get(topic) ?? []
    group.push(c)
    hits.set(topic, group)
  }
  if (!hits.size) return []
  // Prefer the longest name: "organic chemistry" beats "chemistry".
  const best = [...hits.entries()].sort((a, b) => b[0].length - a[0].length)[0]
  return best[1].sort((a, b) => b.questions - a.questions)
}

function chapterAnswer(hit: TutorChapter[], ctx: TutorContext): TutorAnswer {
  const top = hit[0]
  const lines: string[] = []
  const span = yearsLabel([top.first, top.latest])
  const subjectNote = hit.length > 1 ? ` (also a ${hit.slice(1).map((c) => c.subject).join(' and ')} chapter)` : ''
  lines.push(`**${top.topic}**${subjectNote} holds **${top.questions} questions** in the bank, asked in ${top.years} ${top.years === 1 ? 'sitting' : 'sittings'}${span ? ` (${span})` : ''}.`)

  const inChapter = ctx.questions
    .filter((q) => q.topic.toLowerCase() === top.topic.toLowerCase())
    .sort((a, b) => b.repeats - a.repeats || (b.year ?? 0) - (a.year ?? 0))
    .slice(0, 3)

  if (inChapter.length) {
    lines.push(`Start with these, most repeated first:`)
    for (const q of inChapter) {
      const years = yearsLabel(q.years)
      const tail = q.repeats > 1 ? ` — repeated in ${q.repeats} sittings${years ? ` (${years})` : ''}` : years ? ` — ${years}` : ''
      lines.push(`- ${q.prompt} → **${LETTER(q.answer)}. ${q.options[q.answer]}**${tail}`)
    }
  } else {
    lines.push(`No question from this chapter is in the bank yet, so upload a paper that covers it.`)
  }

  const missed = ctx.weak.find((w) => w.chapter.toLowerCase() === top.topic.toLowerCase())
  if (missed) lines.push(`You have missed ${missed.missed} of ${missed.asked} questions from this chapter in practice, so it belongs near the top of your revision.`)

  return {
    kind: 'chapter',
    text: lines.join('\n\n'),
    suggestions: [`Give me a plan for ${top.topic}`, 'Which questions repeat most?', 'What does the paper look like?'],
  }
}

/* ---------------------------------------------------------------- */
/* Finding a question in the bank                                    */
/* ---------------------------------------------------------------- */

/** A bank question that looks like the one typed, with how much of it matched. */
export type QuestionMatch = { question: TutorQuestion; cover: number }

/**
 * The closest bank question to what was typed, or null. A question only counts
 * when the two share several real content words, so "which chapter should I
 * study first" cannot accidentally pull up a random question.
 *
 * `cover` is the share of the typed content words that appear in the bank's
 * copy. A high cover means the student pasted or retyped that question; a low
 * one is a passing mention and should not take over the answer.
 */
export function bestQuestion(query: string, questions: TutorQuestion[]): QuestionMatch | null {
  if (query.trim().length < 18) return null
  const qTokens = tokensOf(query)
  const qLong = [...qTokens].filter((w) => w.length >= 4)
  if (qLong.length < 3) return null

  let best: QuestionMatch | null = null
  let bestScore = 0
  for (const item of questions) {
    const t = tokensOf(item.prompt)
    let shared = 0
    for (const w of qLong) if (t.has(w)) shared++
    if (shared < 3) continue
    const cover = shared / qLong.length
    if (cover < 0.34) continue
    const sim = similarity(item.prompt, query)
    const score = shared + sim * 4
    if (score > bestScore) {
      bestScore = score
      best = { question: item, cover }
    }
  }
  return best
}

function questionAnswer(q: TutorQuestion, ctx: TutorContext): TutorAnswer {
  const lines: string[] = []
  lines.push(`**Answer: ${LETTER(q.answer)}. ${q.options[q.answer]}**`)
  if (q.why) lines.push(q.why)
  else lines.push(`The paper prints only the answer key for this one, so there is no working to quote.`)

  const years = yearsLabel(q.years)
  const asked = q.repeats > 1 ? `asked in ${q.repeats} sittings${years ? ` (${years})` : ''}` : years ? `from ${years}` : ''
  lines.push(`Found in the ${ctx.exam.short} bank: ${list([q.subject, q.topic, asked, q.paperName ? `paper: ${q.paperName}` : ''])}.`)

  if (q.disputed) {
    lines.push(
      `**The answer keys disagree.** Another source marks **${q.disputed}** for this question, so it is left out of practice and mocks. Check it against the official key before you rely on it.`,
    )
  }

  return {
    kind: 'question',
    text: lines.join('\n\n'),
    suggestions: q.topic ? [`What else is asked from ${q.topic}?`, 'Which questions repeat most?'] : ['Which questions repeat most?'],
  }
}

/* ---------------------------------------------------------------- */
/* Repeats, plans and the overview                                   */
/* ---------------------------------------------------------------- */

function repeatAnswer(ctx: TutorContext): TutorAnswer {
  const repeated = ctx.questions.filter((q) => q.repeats > 1).sort((a, b) => b.repeats - a.repeats).slice(0, 5)
  const lines: string[] = []
  if (repeated.length) {
    lines.push(`**${ctx.questions.filter((q) => q.repeats > 1).length} questions in the bank came back in more than one sitting.** These came back most:`)
    repeated.forEach((q, i) => {
      lines.push(`${i + 1}. ${q.prompt} → **${LETTER(q.answer)}. ${q.options[q.answer]}** — ${q.repeats} sittings${yearsLabel(q.years) ? ` (${yearsLabel(q.years)})` : ''}, ${q.subject}${q.topic ? ` · ${q.topic}` : ''}`)
    })
  } else {
    lines.push(`No ${ctx.exam.short} question in the bank repeats word for word, and that is normal for this exam.`)
  }

  const busiest = rankChapters(ctx.chapters).slice(0, 5)
  if (busiest.length) {
    lines.push(`What repeats is the **chapter**, not the wording. These come back in the most sittings:`)
    for (const c of busiest) lines.push(`- ${c.topic} (${c.subject}) — ${c.questions} questions across ${c.years} sittings`)
  }
  return {
    kind: 'repeat',
    text: lines.join('\n\n'),
    suggestions: busiest.length ? [`What is asked from ${busiest[0].topic}?`, 'Make me a one-week revision plan', 'What does the paper look like?'] : ['Make me a one-week revision plan'],
  }
}

function planAnswer(ctx: TutorContext): TutorAnswer {
  const ranked = rankChapters(ctx.chapters)
  if (!ranked.length) {
    return {
      kind: 'plan',
      text: `I can build a plan from the chapter weights in the bank, and there are no ${ctx.exam.short} questions in it yet. Upload a paper with its answer key in the Papers tab and the plan will be built from it.`,
      suggestions: ['What does the paper look like?'],
    }
  }

  const missed = ctx.weak.slice(0, 3)
  const lines: string[] = []
  if (missed.length) {
    lines.push(`**Start with what you have missed:** ${missed.map((w) => `${w.chapter} (${w.missed} of ${w.asked} wrong)`).join(', ')}.`)
  }
  lines.push(`A week built from the papers' own weights — chapters that appear in the most sittings first:`)

  const named = ranked.filter((c) => !isUnnamedChapter(c))
  const week = (named.length ? named : ranked).slice(0, 6)
  week.forEach((c, i) => {
    const count = Math.min(20, Math.max(10, Math.round(c.questions / 6)))
    lines.push(`- **Day ${i + 1} — ${c.topic}** (${c.subject}): ${c.questions} questions in the bank over ${c.years} sittings. Do ${count}, then read the printed working for every miss.`)
  })
  lines.push(`- **Day 7 — full mock** from the Mock test tab, then note which chapters cost you marks.`)

  const fresh = named.filter((c) => c.years === 1).slice(0, 3)
  if (fresh.length) lines.push(`If a day finishes early, take a single-sitting chapter: ${fresh.map((c) => c.topic).join(', ')}.`)

  return {
    kind: 'plan',
    text: lines.join('\n\n'),
    suggestions: [`What is asked from ${week[0].topic}?`, 'Which questions repeat most?', 'What does the paper look like?'],
  }
}

function overviewAnswer(ctx: TutorContext): TutorAnswer {
  const { exam } = ctx
  const facts = patternFacts(exam)
  const lines: string[] = []
  if (ctx.total) {
    const span = yearsLabel(ctx.chapters.flatMap((c) => [c.first, c.latest]))
    lines.push(`I answer from the **${ctx.total.toLocaleString()} ${exam.short} questions** in the bank — ${ctx.chapters.length} chapters across ${exam.subjects.join(', ')}${span ? `, ${span}` : ''}.`)
    lines.push(`Ask me for the answer to a question, a chapter's weight, the questions that repeat, or a revision plan.`)
  } else {
    lines.push(`There are no **${exam.name}** questions in the bank yet, so I can only answer from the paper pattern.`)
    lines.push(`Upload a paper with its answer key in the Papers tab and I will answer from it as well.`)
  }
  lines.push(facts.slice(0, 2).join(' '))
  return {
    kind: 'overview',
    text: lines.join('\n\n'),
    suggestions: ['What does the paper look like?', 'Which chapter should I study first?', 'Make me a one-week revision plan'],
  }
}

/* ---------------------------------------------------------------- */
/* The router                                                        */
/* ---------------------------------------------------------------- */

const PATTERN_WORDS = /pattern|paper look|marks|marking|negative|how many question|duration|time limit|syllabus|how long|subjects|format|total marks/
const REPEAT_WORDS = /repeat|recur|most asked|asked most|most important|common question|frequently|important question/
const PLAN_WORDS = /plan|revis|study first|what should i (study|revise)|priority|schedule|timetable|one.?week|order should/

/**
 * Answer one question from the exam's own data. Always returns something
 * useful: the fallback describes what the bank can answer rather than erroring.
 */
export function answerLocally(query: string, ctx: TutorContext): TutorAnswer {
  const text = query.trim()
  if (!text) return overviewAnswer(ctx)
  const q = text.toLowerCase()

  const found = bestQuestion(text, ctx.questions)
  // A retyped or pasted question outranks a chapter it happens to name.
  if (found && found.cover >= 0.55) return questionAnswer(found.question, ctx)

  const chapterHits = chapterInQuery(text, ctx.chapters)
  const wantsChapterList = /chapter|topic|syllabus/.test(q) && /which|what|list|all/.test(q)
  if (chapterHits.length && !wantsChapterList) return chapterAnswer(chapterHits, ctx)

  if (found) return questionAnswer(found.question, ctx)

  if (PATTERN_WORDS.test(q)) return patternAnswer(ctx)
  if (REPEAT_WORDS.test(q)) return repeatAnswer(ctx)
  if (PLAN_WORDS.test(q)) return planAnswer(ctx)

  if (chapterHits.length) return chapterAnswer(chapterHits, ctx)
  if (ctx.chapters.length && /chapter|topic/.test(q)) return repeatAnswer(ctx)

  return overviewAnswer(ctx)
}

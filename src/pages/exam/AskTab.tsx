import { useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent, KeyboardEvent } from 'react'
import { ArrowUp, Database } from 'lucide-react'

import { ChatBubble } from '../../components/ChatBubble'
import { IconButton } from '../../components/Button'
import { Notice } from '../../components/Notice'
import { postJson } from '../../lib/api'
import { listAttempts, masteryByChapter } from '../../lib/archive'
import type { Attempt, BankRow } from '../../lib/archive'
import { checkModel } from '../../lib/aiStatus'
import type { ModelStatus } from '../../lib/aiStatus'
import type { Exam } from '../../lib/exams'
import { answerLocally, patternFacts, rankChapters, UNNAMED_CHAPTER } from '../../lib/localTutor'
import type { TutorChapter, TutorContext, TutorQuestion, TutorWeak } from '../../lib/localTutor'

type Msg = { id: string; from: 'you' | 'cramly'; text: string; cite?: string | null }

const uid = () => Math.random().toString(36).slice(2, 10)
const LETTER = (i: number) => String.fromCharCode(65 + i)

/**
 * The per-exam chat. Every answer is built here, in the browser, from the
 * exam's own bank and pattern — so it works with no model, no key and no
 * network round trip. When a model is connected it is handed that same answer
 * plus the matching questions as evidence, and its rewrite replaces the
 * wording, never the paper's key.
 */
export function AskTab({ exam, rows }: { exam: Exam; rows: BankRow[] }) {
  const [messages, setMessages] = useState<Msg[]>([])
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [model, setModel] = useState<ModelStatus | null>(null)
  const [degraded, setDegraded] = useState('')
  const aiReady = model?.ok ?? false
  const [attempts, setAttempts] = useState<Attempt[]>([])
  const box = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    let live = true
    checkModel().then((s) => live && setModel(s))
    return () => {
      live = false
    }
  }, [])

  useEffect(() => {
    let live = true
    listAttempts(exam.slug)
      .then((a) => live && setAttempts(a))
      .catch(() => {})
    return () => {
      live = false
    }
  }, [exam.slug])

  /* Chapter weights, derived from the same rows the bank and mock use. */
  const chapters = useMemo<TutorChapter[]>(() => {
    const map = new Map<string, { topic: string; subject: string; questions: number; years: Set<string>; first: number; latest: number }>()
    for (const r of rows) {
      const q = r.question
      const topic = q.topic.trim() || UNNAMED_CHAPTER
      const key = `${q.subject}|${topic}`
      let row = map.get(key)
      if (!row) {
        row = { topic, subject: q.subject, questions: 0, years: new Set(), first: 9999, latest: 0 }
        map.set(key, row)
      }
      row.questions++
      for (const p of r.papers) {
        if (typeof p.year === 'number' && p.year > 1990) {
          row.years.add(String(p.year))
          row.first = Math.min(row.first, p.year)
          row.latest = Math.max(row.latest, p.year)
        } else {
          row.years.add(p.paperId)
        }
      }
    }
    return [...map.values()].map((r) => ({
      topic: r.topic,
      subject: r.subject,
      questions: r.questions,
      years: r.years.size,
      first: r.first,
      latest: r.latest,
    }))
  }, [rows])

  const questions = useMemo<TutorQuestion[]>(
    () =>
      rows.map((r) => ({
        prompt: r.question.prompt,
        options: r.question.options,
        answer: r.question.answer,
        why: r.question.why,
        subject: r.question.subject,
        topic: r.question.topic,
        paperName: r.question.paperName,
        year: r.question.year,
        repeats: r.repeats,
        years: r.papers.map((p) => p.year),
        disputed: r.question.keyConflict,
      })),
    [rows],
  )

  const weak = useMemo<TutorWeak[]>(
    () =>
      masteryByChapter(attempts)
        .filter((c) => c.missed > 0)
        .slice(0, 5)
        .map((c) => ({ chapter: c.chapter, subject: c.subject, missed: c.missed, asked: c.asked })),
    [attempts],
  )

  const ctx = useMemo<TutorContext>(
    () => ({ exam, total: rows.length, chapters, questions, weak, disputed: rows.filter((r) => r.question.keyConflict).length }),
    [exam, rows.length, chapters, questions, weak, rows],
  )

  const chips = [
    `What does the ${exam.short} paper look like?`,
    rows.some((r) => r.repeats > 1) ? 'Which questions repeat most?' : 'Which chapter should I study first?',
    'Make me a one-week revision plan',
  ]

  /** The evidence a model gets: the same facts the local answer was built from. */
  function evidence(local: string) {
    const busiest = rankChapters(chapters).slice(0, 5)
    const repeated = questions.filter((q) => q.repeats > 1).slice(0, 4)
    const keyPoints = [
      ...patternFacts(exam),
      rows.length ? `The ${exam.short} bank holds ${rows.length} questions across ${chapters.length} chapters and ${new Set(rows.map((r) => r.question.subject)).size} subjects.` : `The ${exam.short} bank is empty: no papers with answer keys have been added yet.`,
      ...busiest.map((c) => `Chapter weight: ${c.topic} (${c.subject}) — ${c.questions} questions across ${c.years} sittings.`),
      ...repeated.map((q) => `Repeated question: ${q.prompt} → ${LETTER(q.answer)}. ${q.options[q.answer]} (${q.repeats} sittings).`),
      ...weak.map((w) => `The student has missed ${w.missed} of ${w.asked} questions on ${w.chapter}.`),
    ]
    return {
      title: exam.name,
      subject: exam.category,
      summary: `${exam.about} A grounded answer has already been prepared from this exam's bank and is given below; treat its facts and keys as authoritative.`,
      keyPoints: [...keyPoints, `Prepared answer: ${local}`].slice(0, 12),
    }
  }

  async function ask(text: string) {
    const question = text.trim()
    if (!question || busy) return
    setDraft('')
    const local = answerLocally(question, ctx)
    const answerId = uid()
    const history = messages.slice(-8).map((m) => ({ from: m.from, text: m.text }))

    setMessages((m) => [
      ...m,
      { id: uid(), from: 'you', text: question },
      { id: answerId, from: 'cramly', text: local.text, cite: `the ${exam.short} bank` },
    ])

    if (!aiReady) {
      box.current?.focus()
      return
    }

    // A connected model rewrites the same evidence as a lesson. If it fails the
    // local answer already on screen stands, so the student never sees an error.
    setBusy(true)
    const res = await postJson<{ reply: { text: string; cite: string | null }; degraded?: string }>('/api/chat', {
      message: question,
      context: evidence(local.text),
      fallback: local.text,
      history,
    })
    setBusy(false)
    if (!res.ok) return
    // A failed rewrite still leaves the bank's answer on screen; say why only
    // when the provider explained itself.
    setDegraded(res.data.degraded ?? '')
    setMessages((m) =>
      m.map((x) => (x.id === answerId ? { ...x, text: res.data.reply.text, cite: res.data.reply.cite ?? `the ${exam.short} bank` } : x)),
    )
    box.current?.focus()
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    void ask(draft)
  }
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      void ask(draft)
    }
  }

  return (
    <div className="grid gap-5">
      <div>
        <h2 className="text-[17px] font-medium">Ask about {exam.name}</h2>
        <p className="mt-1.5 max-w-2xl text-[14px] text-muted">
          Answers are built from this exam's own questions, papers and pattern, so they work without a model. When a model is connected it
          rewrites the same evidence as a lesson and cannot replace the paper's key.
        </p>
        <p className="mt-2 flex items-center gap-1.5 text-[12.5px] text-faint">
          <Database aria-hidden className="size-3.5" />
          {rows.length.toLocaleString()} questions · {chapters.length} chapters
          {weak.length ? ` · ${weak.length} chapter${weak.length === 1 ? '' : 's'} you have missed` : ''}
        </p>
      </div>

      <div className="grid max-h-[58vh] gap-4 overflow-y-auto rounded-[24px] border border-line bg-white/2 p-5" aria-live="polite">
        {messages.length === 0 && !busy ? (
          <p className="m-auto max-w-sm text-center text-[14px] text-faint">
            Ask anything about {exam.short}: the pattern, a chapter's weight, the answer to a question from the bank, or what to revise first.
          </p>
        ) : null}
        {messages.map((m) => (
          <ChatBubble key={m.id} from={m.from} text={m.text} cite={m.cite ?? null} />
        ))}
      </div>

      {!busy && (
        <div className="flex flex-wrap gap-2">
          {chips.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => void ask(c)}
              className="min-h-9 rounded-full border border-line-strong bg-white/4 px-3.5 text-[13px] text-soft transition-colors hover:border-leaf/40 hover:text-fg"
            >
              {c}
            </button>
          ))}
        </div>
      )}

      {busy && <Notice tone="info">Explaining that from the same questions…</Notice>}

      {degraded && (
        <Notice tone="info">
          <strong className="font-semibold">The model could not be used.</strong> {degraded} The answer above is the bank's own, with the
          paper's key.
        </Notice>
      )}

      <form onSubmit={submit} className="glass flex items-end gap-2 rounded-[22px] p-2 pl-4">
        <label htmlFor="ask-exam" className="sr-only">
          Ask about {exam.name}
        </label>
        <textarea
          id="ask-exam"
          ref={box}
          rows={1}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKey}
          placeholder={`Ask about ${exam.short}…`}
          className="max-h-40 min-h-11 flex-1 resize-none bg-transparent py-2.5 text-[15px] outline-none placeholder:text-faint"
        />
        <IconButton type="submit" label="Send" variant="leaf" disabled={!draft.trim()}>
          <ArrowUp className="size-5" />
        </IconButton>
      </form>
      <p className="text-[12.5px] text-faint">Enter to send, Shift and Enter for a new line.</p>
    </div>
  )
}

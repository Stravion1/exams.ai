/*
  The pre-mined banks that ship with the build, one per exam.

  Each exam reads `<slug>-bank.jsonz` (gzipped at level 9) with the plain
  `<slug>-bank.json` as the fallback for a browser without DecompressionStream,
  plus `<slug>-topics.json` for the chapter weights. An exam with no files in
  this table, or whose files are not present in `public/data`, simply loads
  nothing: uploads still work and the page says the bank is empty.

  Adding an exam's bank is therefore a data change, not a code change: mine the
  papers into `public/data/<slug>-bank.json(z)` and add its slug below.
*/

import type { BankQuestion } from './archive'

/** A row of the pre-mined archive: everything except the ids the app adds. */
export type BundledRow = Omit<BankQuestion, 'id' | 'exam' | 'key'>

/** The shipped bank: a paper table plus positional question rows. */
export type CompactBank = {
  v: number
  papers: [string, number | null, string][]
  rows: [number, string, string, string, string[], number, string?, number?, number?][]
  /** Row index -> the answer a second source gives, where the two disagree. */
  conflicts?: Record<string, string>
}

/** One chapter's share of the past papers, with how many sittings it appeared in. */
export type TopicRow = { topic: string; questions: number; years: number; first: number; latest: number }

type BankFiles = { json: string; gz: string; topics: string }

const BANKS: Record<string, BankFiles> = {
  'neet-ug': {
    json: '/data/neet-bank.json',
    gz: '/data/neet-bank.jsonz',
    topics: '/data/neet-topics.json',
  },
  'jee-main': {
    json: '/data/jee-main-bank.json',
    gz: '/data/jee-main-bank.jsonz',
    topics: '/data/jee-main-topics.json',
  },
}

/** True when this exam is meant to ship a mined bank. */
export function hasBundledBank(slug: string) {
  return slug in BANKS
}

function expand(bank: CompactBank): BundledRow[] {
  return bank.rows.map(([paper, subject, topic, prompt, options, answer, why, shared, from], index) => {
    const [paperId, year, paperName] = bank.papers[paper] ?? ['', null, '']
    return {
      paperId,
      paperName,
      year,
      subject,
      topic,
      prompt,
      options,
      answer,
      why: why ?? '',
      // 1 means the working was borrowed from the same question in another paper.
      whySource: why ? (shared === 1 ? ('shared' as const) : ('printed' as const)) : undefined,
      whyFrom: shared === 1 && typeof from === 'number' ? bank.papers[from]?.[2] : undefined,
      keyConflict: bank.conflicts?.[String(index)],
    }
  })
}

async function readGzip(url: string): Promise<CompactBank | null> {
  if (typeof DecompressionStream === 'undefined') return null
  const res = await fetch(url)
  if (!res.ok || !res.body) return null
  try {
    const stream = res.body.pipeThrough(new DecompressionStream('gzip'))
    return JSON.parse(await new Response(stream).text()) as CompactBank
  } catch {
    return null
  }
}

/**
 * Load one exam's shipped bank and chapter weights. Returns null when the exam
 * ships no bank or its files are not in `public/data` yet.
 */
export async function loadBundledBank(slug: string): Promise<{ rows: BundledRow[]; topics: TopicRow[] } | null> {
  const files = BANKS[slug]
  if (!files) return null

  const [gz, topicRows] = await Promise.all([
    readGzip(files.gz).catch(() => null),
    fetch(files.topics)
      .then((r) => (r.ok ? (r.json() as Promise<TopicRow[]>) : []))
      .catch(() => [] as TopicRow[]),
  ])

  let bank = gz
  if (!bank) {
    bank = await fetch(files.json)
      .then((r) => (r.ok ? (r.json() as Promise<CompactBank>) : null))
      .catch(() => null)
  }
  if (!bank || !Array.isArray(bank.rows) || !bank.rows.length) return null

  return {
    rows: expand(bank),
    topics: Array.isArray(topicRows) ? topicRows : [],
  }
}

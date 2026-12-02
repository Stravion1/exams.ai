// Writes one exam's mined questions in the compact shape the app loads:
// public/data/<exam>-bank.json with a .jsonz twin, plus <exam>-topics.json.
//
// A paper's name and year are stored once in a table and a question is a
// positional row instead of an object repeating eight keys, which keeps the
// shipped file small enough to fetch on a phone.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = new URL('..', import.meta.url).pathname

/**
 * @param {string} base file name stem: 'neet' writes neet-bank.json, which is
 *   what src/lib/bank.ts loads for the NEET exam
 * @param {Array} questions with paperId, paperName, year, subject, topic, prompt,
 *   options, answer, why, whySource?, whyFromPaper?, keyConflict?
 * @param {Array} chapters chapter rows for the analysis tab
 */
export function writeBank(base, questions, chapters) {
  const paperIndex = new Map()
  const papers = []
  for (const q of questions) {
    if (paperIndex.has(q.paperId)) continue
    paperIndex.set(q.paperId, papers.length)
    papers.push([q.paperId, q.year ?? null, q.paperName])
  }

  const rows = questions.map((q) => {
    const row = [paperIndex.get(q.paperId), q.subject, q.topic, q.prompt, q.options, q.answer]
    // Most questions have no readable solution: leave the slot off entirely.
    if (q.why) {
      row.push(q.why)
      // 1 marks working lent by the same question in another paper, so the UI
      // says where it came from instead of implying this paper printed it.
      if (q.whySource === 'shared') row.push(1, paperIndex.get(q.whyFromPaper) ?? 0)
    }
    return row
  })

  // Row index -> the answer another source gives, where the two disagree.
  const conflicts = {}
  questions.forEach((q, i) => {
    if (q.keyConflict) conflicts[i] = q.keyConflict
  })

  const json = JSON.stringify({ v: 1, papers, rows, conflicts })

  /*
    The asset layer transparently decompresses any *.gz it serves, so a
    bank.json.gz would reach the browser as the full 1 MB anyway. The compressed
    copy therefore carries a `.jsonz` extension and the page inflates it with
    DecompressionStream; the plain JSON stays beside it as the fallback.
  */
  mkdirSync(join(ROOT, 'public/data'), { recursive: true })
  writeFileSync(join(ROOT, `public/data/${base}-bank.json`), json)
  const gz = Bun.gzipSync(json, { level: 9 })
  writeFileSync(join(ROOT, `public/data/${base}-bank.jsonz`), gz)
  writeFileSync(join(ROOT, `public/data/${base}-topics.json`), JSON.stringify(chapters))

  return {
    questions: questions.length,
    papers: papers.length,
    chapters: chapters.length,
    conflicts: Object.keys(conflicts).length,
    bytes: json.length,
    gz: gz.length,
  }
}

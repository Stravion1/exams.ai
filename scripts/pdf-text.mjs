// Text of one PDF, page by page, for the miners.
//
// The extraction has to match what the browser does in src/lib/pdf.ts, because a
// paper mined here and the same paper uploaded by a student must read the same.
import { readFileSync } from 'node:fs'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'

const cache = new Map()

export async function pdfText(path) {
  if (cache.has(path)) return cache.get(path)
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
  const text = pages.join('\n')
  cache.set(path, text)
  return text
}

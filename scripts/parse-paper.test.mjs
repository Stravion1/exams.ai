// Checks for the offline paper reader in src/lib/parsePaper.ts — the parser that
// lets a student add a paper with no model at all.
// Run with `bun run test`.
import { parsePaper } from '../src/lib/parsePaper.ts'

let failures = 0
const ok = (name, cond, extra = '') => {
  if (cond) console.log(`  ok   ${name}`)
  else {
    failures++
    console.log(`  FAIL ${name} ${extra}`)
  }
}

const neet = { exam: 'neet-ug', subjects: ['Physics', 'Chemistry', 'Botany', 'Zoology'] }

const fullPaper = `Question 1: Which of the following is the SI unit of force?
Options:
(1)   newton
(2)   joule
(3)   watt
(4)   pascal
Answer: (1)
Solution: Newton is the SI unit of force. It is the force that gives a mass of one kilogram an acceleration of one metre per second squared.

Question 2: In which parts of the plant is auxin mainly synthesised?
Options:
(1)   Only in roots
(2)   Only in shoot tips
(3)   Both (1) and (2)
(4)   Neither
Answer: (2)
Solution: Auxin is produced in the growing shoot tips and in young leaves, where cell division is fastest.

Question 3: Match the columns and choose the correct option.
(a) Column one   (b) Column two
Options:
(1)   a-1 b-2
(2)   a-2 b-1
(3)   a-1 b-1
(4)   a-2 b-2
Answer: (4)
Solution:
`

console.log('full paper format')
const full = parsePaper(fullPaper, neet)
ok('detects the format', full.format === 'full-paper', full.format)
ok('finds every question', full.questions.length === 3, String(full.questions.length))
ok('reads the keyed option', full.questions[0]?.answer === 0, String(full.questions[0]?.answer))
ok('reads a second key', full.questions[1]?.answer === 1, String(full.questions[1]?.answer))
ok('reads the fourth option as the key', full.questions[2]?.answer === 3, String(full.questions[2]?.answer))
ok('keeps the option text', full.questions[0]?.options[0] === 'newton', full.questions[0]?.options[0])
ok('splits options around a bracketed option', full.questions[1]?.options[2] === 'Both (1) and (2)', full.questions[1]?.options[2])
ok('keeps the printed working', (full.questions[0]?.why ?? '').includes('SI unit of force'))
ok('drops an unreadable working', full.questions[2]?.why === '', JSON.stringify(full.questions[2]?.why))
ok('names the subject from the paper order', full.questions[0]?.subject === 'Physics', full.questions[0]?.subject)

console.log('subject split for a three-subject exam')
const nouns = ['block', 'cart', 'sphere', 'rod', 'ring', 'disc']
const jeeText = nouns
  .map(
    (noun, i) => `Question ${i + 1}: A ${noun} of mass ${i + 2} kg moves along a straight track under a constant force.
Options:
(1)   one
(2)   two
(3)   three
(4)   four
Answer: (1)
Solution: It follows from the definition of constant acceleration along a straight line.
`,
  )
  .join('\n')
const jee = parsePaper(jeeText, { exam: 'jee-main', subjects: ['Physics', 'Chemistry', 'Mathematics'] })
ok('six questions', jee.questions.length === 6, String(jee.questions.length))
ok('first third is Physics', jee.questions[0]?.subject === 'Physics', jee.questions[0]?.subject)
ok('middle third is Chemistry', jee.questions[2]?.subject === 'Chemistry', jee.questions[2]?.subject)
ok('last third is Mathematics', jee.questions[5]?.subject === 'Mathematics', jee.questions[5]?.subject)

console.log("split follows the paper's own numbering, not the usual count")
// JEE Main prints 75 questions in some sessions and 90 in others; NEET 200 until
// 2024 and 180 since. A fixed count put the last five Physics questions of a
// 90-question paper into Chemistry.
const longPaper = Array.from(
  { length: 90 },
  // A word, not a bare digit: prompt normalisation drops one-character tokens,
  // so single-digit numbers alone let different questions collapse into one.
  (_, i) => `Question ${i + 1}: A body labelled item${i + 1} of mass ${i + 3} kg moves along a straight track under a force.
Options:
(1)   one
(2)   two
(3)   three
(4)   four
Answer: (1)
Solution: It follows from the definition of constant acceleration along a straight line.
`,
).join('\n')
const long = parsePaper(longPaper, { exam: 'jee-main', subjects: ['Physics', 'Chemistry', 'Mathematics'] })
ok('ninety questions', long.questions.length === 90, String(long.questions.length))
ok('the last Physics question stays Physics', long.questions[29]?.subject === 'Physics', long.questions[29]?.subject)
ok('the first Chemistry question is Chemistry', long.questions[30]?.subject === 'Chemistry', long.questions[30]?.subject)
ok('the last question is Mathematics', long.questions[89]?.subject === 'Mathematics', long.questions[89]?.subject)

console.log('chapter set format')
const chapterHead = (n) => `Q${n} Step-by-step solution Q${n} Step-by-step solution\nprepwiser.in/neet/questions/neet-2023-cell-cycle\n`
const chapter =
  'Answers follow the questions.\n' +
  chapterHead(1) +
  `Which organelle is called the powerhouse of the cell?
(1)   Ribosome
(2)   Mitochondrion
(3)   Golgi body
(4)   Lysosome
` +
  chapterHead(2) +
  `During which phase of mitosis do chromatids separate?
(1)   Prophase
(2)   Metaphase
(3)   Anaphase
(4)   Telophase
` +
  chapterHead(3) +
  `Which process halves the chromosome number?
(1)   Mitosis
(2)   Meiosis
(3)   Amitosis
(4)   Binary fission
` +
  'Answer keys:\n1. 2\n2. 3\n3. 2\n'
const set = parsePaper(chapter, { ...neet, name: 'PrepWiser_Cell-Cycle-and-Cell-Division_NEET-PYQs.pdf' })
ok('detects a chapter set', set.format === 'chapter-set', set.format)
ok('reads every question', set.questions.length === 3, String(set.questions.length))
ok('takes the chapter from the file name', set.questions[0]?.topic === 'Cell Cycle and Cell Division', set.questions[0]?.topic)
ok('takes the subject from the chapter', set.questions[0]?.subject === 'Biology', set.questions[0]?.subject)
ok('reads the trailing answer key', set.questions.map((q) => q.answer).join(',') === '1,2,1', set.questions.map((q) => q.answer).join(','))
ok('reads the sitting from the question link', set.questions[0]?.year === 2023, String(set.questions[0]?.year))

console.log('unknown layouts')
ok('plain prose yields nothing', parsePaper('These are my notes on photosynthesis. They have no questions.', neet).questions.length === 0)
ok('empty text yields nothing', parsePaper('   ', neet).questions.length === 0)
ok('format is none', parsePaper('nothing here', neet).format === 'none')

console.log('incomplete questions are dropped')
const broken = `Question 1: Which of the following is a noble gas?
Options:
(1)   oxygen
(2)   nitrogen
Answer: (1)
Explanation: The paper forgot two options.
`
ok('a question with two options is dropped', parsePaper(broken, neet).questions.length === 0)

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed')
process.exit(failures ? 1 : 0)

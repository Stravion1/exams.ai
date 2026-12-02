// Checks for the local tutor in src/lib/localTutor.ts — the answers the Ask tab
// builds from an exam's own bank with no model call.
// Run with `bun run test`.
import { answerLocally, bestQuestion, patternFacts } from '../src/lib/localTutor.ts'

let failures = 0
const ok = (name, cond, extra = '') => {
  if (cond) console.log(`  ok   ${name}`)
  else {
    failures++
    console.log(`  FAIL ${name} ${extra}`)
  }
}

const neet = {
  name: 'NEET UG',
  short: 'NEET',
  authority: 'National Testing Agency (NTA)',
  about: 'One paper of Physics, Chemistry and Biology.',
  stages: ['Single paper'],
  subjects: ['Physics', 'Chemistry'],
  pattern: { questions: 180, minutes: 200, marks: 720, negative: '−1 for each wrong answer' },
  years: [2025],
}

const jee = { ...neet, name: 'JEE Main', short: 'JEE Main', subjects: ['Physics', 'Chemistry', 'Mathematics'], pattern: { questions: 75, minutes: 180, marks: 300, negative: '−1 for each wrong answer' } }

const motion = {
  prompt: 'A body of mass 2 kg is acted on by a constant force of 6 N. What is its acceleration?',
  options: ['1 m/s²', '2 m/s²', '3 m/s²', '6 m/s²'],
  answer: 2,
  why: 'From Newton’s second law, a = F/m = 6/2 = 3 m/s².',
  subject: 'Physics',
  topic: 'Laws of Motion',
  paperName: 'NEET 2025 Question Paper.pdf',
  year: 2025,
  repeats: 3,
  years: [2023, 2024, 2025],
}

const thermo = {
  prompt: 'For an isothermal expansion of an ideal gas, which quantity is zero?',
  options: ['Work done', 'Change in internal energy', 'Heat absorbed', 'Change in entropy'],
  answer: 1,
  why: 'Internal energy depends only on temperature, which is constant here.',
  subject: 'Chemistry',
  topic: 'Thermodynamics',
  paperName: 'NEET 2023 Question Paper.pdf',
  year: 2023,
  repeats: 1,
  years: [2023],
}

const disputed = {
  ...thermo,
  prompt: 'The standard enthalpy of formation of a compound in its standard state is taken as what?',
  disputed: 'D',
}

const ctx = {
  exam: neet,
  total: 2,
  chapters: [
    { topic: 'Laws of Motion', subject: 'Physics', questions: 40, years: 5, first: 2019, latest: 2025 },
    { topic: 'Thermodynamics', subject: 'Chemistry', questions: 25, years: 4, first: 2019, latest: 2024 },
  ],
  questions: [motion, thermo, disputed],
  weak: [{ chapter: 'Laws of Motion', subject: 'Physics', missed: 2, asked: 3 }],
  disputed: 1,
}

console.log('paper pattern')
const pattern = answerLocally('What does the NEET paper look like?', ctx)
ok('pattern intent', pattern.kind === 'pattern', pattern.kind)
ok('states the question count', pattern.text.includes('180 questions'))
ok('states the marks', pattern.text.includes('720'))
ok('states the marking', pattern.text.includes('−1'))
ok('names the subjects', pattern.text.includes('Physics'))

console.log('a question from the bank')
const solved = answerLocally(motion.prompt, ctx)
ok('question intent', solved.kind === 'question', solved.kind)
ok('gives the keyed option', solved.text.includes('Answer: C. 3 m/s²'), solved.text)
ok('quotes the printed working', solved.text.includes('a = F/m'))
ok('says when it was asked', solved.text.includes('3 sittings'))

const partial = answerLocally('body of mass 2 kg acted on by a constant force of 6 N what is its acceleration', ctx)
ok('a slightly reworded question still matches', partial.kind === 'question', partial.kind)

ok('a short question is not matched', bestQuestion('what is acceleration', ctx.questions) === null)
ok('an unrelated sentence is not matched', bestQuestion('Which chapter should I study first in the syllabus?', ctx.questions) === null)

console.log('disputed keys')
const clash = answerLocally(disputed.prompt, ctx)
ok('says the keys disagree', clash.text.toLowerCase().includes('answer keys disagree'), clash.text)
ok('names the other key', clash.text.includes('**D**'))

console.log('chapters')
const chapter = answerLocally('What is asked from Laws of Motion?', ctx)
ok('chapter intent', chapter.kind === 'chapter', chapter.kind)
ok('counts the chapter', chapter.text.includes('40 questions'))
ok('names a question from it', chapter.text.includes('acceleration'))
ok('mentions what was missed', chapter.text.includes('missed 2 of 3'))

console.log('repeats and plans')
const repeats = answerLocally('Which questions repeat most?', ctx)
ok('repeat intent', repeats.kind === 'repeat', repeats.kind)
ok('lists the repeated question', repeats.text.includes('mass 2 kg'))
ok('names chapter coverage', repeats.text.includes('Laws of Motion'))

const plan = answerLocally('Make me a one-week revision plan', ctx)
ok('plan intent', plan.kind === 'plan', plan.kind)
ok('has seven days', plan.text.includes('Day 1') && plan.text.includes('Day 7'))
ok('starts with what was missed', plan.text.includes('Start with what you have missed'))

console.log('no bank yet (JEE Main)')
const empty = { ...ctx, exam: jee, total: 0, chapters: [], questions: [], weak: [], disputed: 0 }
const emptyPattern = answerLocally('What does the JEE Main paper look like?', empty)
ok('pattern still answers', emptyPattern.kind === 'pattern' && emptyPattern.text.includes('75 questions'))
const emptyPlan = answerLocally('Make me a one-week revision plan', empty)
ok('plan says the bank is empty', emptyPlan.kind === 'plan' && emptyPlan.text.includes('no JEE Main questions'), emptyPlan.text)
const emptyAsk = answerLocally('hello', empty)
ok('fallback is the overview', emptyAsk.kind === 'overview', emptyAsk.kind)
ok('overview is honest about the empty bank', emptyAsk.text.includes('no **JEE Main** questions'), emptyAsk.text)
ok('overview offers the pattern', emptyAsk.text.includes('75 questions in 180 minutes'))

const facts = patternFacts(jee)
ok('facts carry the pattern', facts.some((f) => f.includes('75 questions in 180 minutes')))
ok('facts carry the marking', facts.some((f) => f.includes('−1')))

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed')
process.exit(failures ? 1 : 0)

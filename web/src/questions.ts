/** One question from a worker's message, with any indented lines under it (for example the meetings it asks about). */
export interface Question {
  text: string;
}

const LIST_ITEM = /^(\s*)(?:\d{1,2}[.)]|[-*•])\s+(.*)$/;
const HEADING = /^\s*(?:#{1,4}\s*)?(?:\*\*)?\s*(?:open\s+)?questions?(?:\s+for\s+you)?\s*:?\s*(?:\*\*)?\s*:?\s*$/i;

/**
 * Splits a worker's message into the questions it asks: the list under a "Questions:" heading, else the last list in
 * the message, else the lines that end with "?". Sub-items stay with their question. The final QUESTION:/DONE: line
 * is a summary, not a question of its own.
 */
export function parseQuestions(message: string): Question[] {
  const lines = message.split('\n').filter((l) => !/^\s*(QUESTION|DONE):/i.test(l));
  const heading = lines.findIndex((l) => HEADING.test(l));
  let block: string[];
  if (heading >= 0) {
    block = lines.slice(heading + 1);
  } else {
    // The last run of list items (with their indented continuation lines) in the message.
    let end = lines.length - 1;
    while (end >= 0 && !lines[end]!.trim()) end--;
    let start = end;
    while (start >= 0 && (LIST_ITEM.test(lines[start]!) || /^\s{2,}\S/.test(lines[start]!) || !lines[start]!.trim())) start--;
    block = lines.slice(start + 1, end + 1);
  }
  const items: { indent: number; text: string }[] = [];
  for (const line of block) {
    const m = LIST_ITEM.exec(line);
    if (m) items.push({ indent: m[1]!.length, text: m[2]!.trim() });
    else if (line.trim() && items.length) items[items.length - 1]!.text += `\n${line.trim()}`;
  }
  if (items.length) {
    const top = Math.min(...items.map((i) => i.indent));
    const out: Question[] = [];
    for (const it of items) {
      if (it.indent <= top || !out.length) out.push({ text: it.text });
      else out[out.length - 1]!.text += `\n- ${it.text}`;
    }
    if (out.some((q) => q.text.includes('?'))) return out;
  }
  return lines.map((l) => l.trim()).filter((l) => /\?[\s*_`"')\]]*$/.test(l)).slice(-8).map((text) => ({ text: text.replace(/^[-*>#\s]+/, '') }));
}

/** The answers as one message the worker can map back: numbered like its questions, with a short echo of each. */
export function composeAnswers(questions: Question[], answers: string[], extra: string): string {
  const parts = questions
    .map((q, i) => ({ q, a: (answers[i] ?? '').trim(), n: i + 1 }))
    .filter((x) => x.a)
    .map(({ q, a, n }) => `${n}. (${q.text.split('\n')[0]!.split(/\s+/).slice(0, 8).join(' ').replace(/[*_`]/g, '')}…) ${a}`);
  const skipped = questions.map((_, i) => i + 1).filter((n) => !(answers[n - 1] ?? '').trim());
  return [
    'Answers to your questions:',
    ...parts,
    ...(skipped.length && parts.length ? [`No answer yet to: ${skipped.join(', ')}.`] : []),
    ...(extra.trim() ? [extra.trim()] : []),
  ].join('\n');
}

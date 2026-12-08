import { useState, type SyntheticEvent } from 'react';
import type { Session } from '@ao/shared';
import { RISK_CLASS } from '../describe';
import { useAnswers } from '../useAnswers';
import { keysOf, useDecision } from '../useDecision';

/** Keeps clicks and typing inside the strip from selecting or renaming the session card around it. */
const stop = (e: SyntheticEvent) => e.stopPropagation();
const firstLine = (text: string) => text.split('\n').find((l) => l.trim())?.replace(/[*_`]/g, '').trim() ?? '';

/** A permission prompt or choice, short: the tool and what it is about, Approve and Deny. A click on the text shows more. */
function PromptStrip({ session }: { session: Session }) {
  const [open, setOpen] = useState(false);
  const { pane, call, described: d, choice, options, yes, approveOption, why, busy, error, press, deny } = useDecision(session);
  const risk = d.risk ? RISK_CLASS[d.risk] : '';
  return (
    <div className={`strip ${risk}`} onClick={stop} onDoubleClick={stop}>
      <div className="strip-head" onClick={() => setOpen((v) => !v)} title={open ? 'Show less' : 'Show what it wants and why'}>
        <span className={`risk-dot ${risk}`} />
        <span className="strip-tool">{call?.tool.replace(/^mcp__(.+?)__/, '$1 ') ?? 'Prompt'}</span>
        <span className="strip-what">{d.object ?? d.action}</span>
        <span className="strip-toggle">{open ? '▴' : '▾'}</span>
      </div>
      {open && (
        <div className="strip-more">
          <div>{d.action}{d.risk && <span className={`risk ${risk}`}>{d.risk}</span>}</div>
          {d.object && <code className="strip-object">{d.object}</code>}
          {why && <div className="strip-why">{why}</div>}
        </div>
      )}
      {choice ? (
        <div className="strip-options">
          {options.map((o) => <button key={o.key} className="ghost" disabled={busy} onClick={() => press(keysOf(o))} title={o.label}>{o.label}</button>)}
        </div>
      ) : (
        <div className="strip-actions">
          <button className="approve" disabled={!pane || busy || !approveOption} onClick={() => approveOption && press(keysOf(approveOption))}
            title={pane ? approveOption?.label : 'Loading the prompt'}>
            {yes || !approveOption ? 'Approve' : approveOption.label}
          </button>
          <button className="deny ghost" disabled={busy} onClick={deny}>Deny</button>
        </div>
      )}
      {error && <div className="error small">{error}</div>}
    </div>
  );
}

/** A plain-text question, short: its first line and an answer box. With several questions, a click shows one box each. */
function QuestionStrip({ session }: { session: Session }) {
  const [open, setOpen] = useState(false);
  const a = useAnswers(session);
  const many = a.questions.length > 1;
  const head = a.questions.length ? firstLine(a.questions[0]!.text) : a.summary;
  const enter = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      a.send();
    }
  };
  return (
    <div className="strip ask" onClick={stop} onDoubleClick={stop}>
      <div className="strip-head" onClick={() => setOpen((v) => !v)} title={open ? 'Show less' : 'Show the questions'}>
        <span className="risk-dot ask" />
        <span className="strip-tool">{many ? `${a.questions.length} questions` : 'Asks'}</span>
        <span className="strip-what">{head}</span>
        <span className="strip-toggle">{open ? '▴' : '▾'}</span>
      </div>
      {open && many && a.questions.map((q, i) => (
        <label key={i} className="strip-q">
          <span>{i + 1}. {firstLine(q.text)}</span>
          <input value={a.answers[i] ?? ''} placeholder="Answer (optional)" onChange={(e) => a.setAnswer(i, e.target.value)} onKeyDown={enter} />
        </label>
      ))}
      {open && !many && a.message && <div className="strip-why">{a.message}</div>}
      <div className="strip-actions">
        <input className="strip-input" value={a.extra} onChange={(e) => a.setExtra(e.target.value)} onKeyDown={enter}
          placeholder={many ? (open ? 'Anything else (optional)' : 'Answer all, or open for one box each') : 'Your answer, Enter sends'} />
        <button className="approve" disabled={!a.hasAnswer || a.sending} onClick={a.send}>{a.sending ? 'Sent' : 'Send'}</button>
      </div>
      {a.error && <div className="error small">{a.error}</div>}
    </div>
  );
}

/**
 * The decision a session waits on, inside its card: short, with the controls to answer it there. Permission prompts and
 * choices are answered through `useDecision`, which checks the prompt did not change since it was shown; plain-text
 * answers go to the session as the user's own words.
 */
export function DecisionStrip({ session }: { session: Session }) {
  return session.activity.startsWith('Asked:') ? <QuestionStrip session={session} /> : <PromptStrip session={session} />;
}

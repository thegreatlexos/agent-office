import { useEffect, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { ChatMessage, Session } from '@ao/shared';
import { api } from '../api';
import { usePersisted } from '../usePersisted';
import { HSplitter } from './HSplitter';

type Item =
  | { kind: 'msg'; msg: ChatMessage }
  | { kind: 'tools'; id: string; tools: ChatMessage[] };

/** Consecutive tool calls collapse into one expandable line. A call that delivered a message to a worker gets its own. */
function group(messages: ChatMessage[]): Item[] {
  const out: Item[] = [];
  for (const m of messages) {
    const last = out[out.length - 1];
    if (m.role === 'tool' && !m.worker) {
      if (last?.kind === 'tools') last.tools.push(m);
      else out.push({ kind: 'tools', id: m.id, tools: [m] });
    } else out.push({ kind: 'msg', msg: m });
  }
  return out;
}

/** Pastes longer than this become a file, like Claude Code's "[Pasted text]": the input box and relays stay short. */
const LONG_PASTE_CHARS = 2000;
const LONG_PASTE_LINES = 40;

const time = (ts: number) => (ts ? new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '');

/** "[agent-office] worker "x" (id y) finished its turn. Task: ..." -> a short status line. */
function digestText(text: string): string {
  return text.replace(/^\[agent-office\]\s*/, '').replace(/\s*Use read_session[^|]*/g, '').replace(/\(id [a-f0-9]+\)\s*/g, '');
}

/** The worker updates that get their own look. Anything else keeps the plain line. */
type ParsedDigest =
  | { kind: 'ask'; worker: string; question: string; cost?: string }
  | { kind: 'done'; worker: string; result: string; cost?: string }
  | { kind: 'ended'; worker: string };

const ASKED = /^worker "(.+?)" ASKED THE USER: (.*?)(?: \(tokens so far: ([^;)]*)([^)]*)\))?(?: The questions are also in the user's Inbox.*)?$/s;
const FINISHED = /^worker "(.+?)" finished: (?:DONE:\s*)?(.*?)(?: \(tokens so far: ([^;)]*)([^)]*)\))?(?: Tell the user the result.*)?$/s;
const ENDED = /^worker "(.+?)" ended\.\s*$/;

/** The token note of an update, short: "120k in, 8k out", plus a warning when the worker is over its soft budget. */
const costOf = (tokens: string | undefined, rest: string | undefined) =>
  tokens && `${tokens.replace(',', ', ')}${rest?.includes('OVER the soft budget') ? ', over the soft budget' : ''}`;

/** Splits a cleaned digest line into the worker, its question or result, and the token note. Returns null for other updates. */
function parseDigest(line: string): ParsedDigest | null {
  const ask = ASKED.exec(line);
  if (ask) return { kind: 'ask', worker: ask[1]!, question: ask[2]!, cost: costOf(ask[3], ask[4]) };
  const done = FINISHED.exec(line);
  if (done) return { kind: 'done', worker: done[1]!, result: done[2]!, cost: costOf(done[3], done[4]) };
  const ended = ENDED.exec(line);
  return ended ? { kind: 'ended', worker: ended[1]! } : null;
}

/** One digest can report several workers ("x ended. | y ended."): one line each, so each opens its own worker. */
const splitDigest = (text: string) => text.replace(/^\[agent-office\]\s*/, '').split(/ \| (?=worker ")/);

const workerIdOf = (digest: string) => /\(id ([a-f0-9]+)\)/.exec(digest)?.[1];

/** Markdown links open in a new tab, so a click never navigates the app away. */
const NEW_TAB_LINKS = { a: (props: React.ComponentProps<'a'>) => <a {...props} target="_blank" rel="noreferrer" /> };

interface WorkerEvent { workerId: string; key?: string; asks: boolean }

/** Each chat entry about a worker, in order: its updates (keyed like the rendered Digest) and the Boss's messages to it. */
function workerEvents(items: Item[]): WorkerEvent[] {
  return items.flatMap((it): WorkerEvent[] => {
    if (it.kind !== 'msg') return [];
    const m = it.msg;
    if (m.role === 'tool' && m.worker) return [{ workerId: m.worker.id, asks: false }];
    if (m.role !== 'system') return [];
    return splitDigest(m.text).flatMap((part, i): WorkerEvent[] => {
      const workerId = workerIdOf(part);
      return workerId ? [{ workerId, key: `${m.id}:${i}`, asks: ASKED.test(digestText(part).trim()) }] : [];
    });
  });
}

/** Keys of question updates that a later entry about the same worker has overtaken: answered, relayed or finished. */
function overtakenQuestions(items: Item[]): Set<string> {
  const openAsk = new Map<string, string>();
  const overtaken = new Set<string>();
  for (const e of workerEvents(items)) {
    const earlier = openAsk.get(e.workerId);
    if (earlier) overtaken.add(earlier);
    openAsk.delete(e.workerId);
    if (e.asks && e.key) openAsk.set(e.workerId, e.key);
  }
  return overtaken;
}

/**
 * A worker's message straight from its transcript, loaded when opened: what it received from the Boss ('in') or last
 * wrote ('out'). The user sees it whole and unaltered instead of retold (or cut) by the Boss.
 */
function WorkerMessage({ workerId, at, dir }: { workerId: string; at: number; dir: 'in' | 'out' }) {
  const [full, setFull] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void api.exchange(workerId, at, dir)
      .then((r) => alive && setFull(r.text ?? (dir === 'in' ? '(no message reached the worker)' : '(no message found)')))
      .catch((e: Error) => alive && setFull(`Could not load it: ${e.message}`));
    return () => { alive = false; };
  }, [workerId, at, dir]);
  return (
    <div className="digest-full md">
      {full === null ? 'Loading…' : <Markdown remarkPlugins={[remarkGfm]}>{full}</Markdown>}
    </div>
  );
}

/** A worker's update. Click it for the worker's own message. */
function Digest({ msg, text, overtaken }: { msg: ChatMessage; text: string; overtaken: boolean }) {
  const workerId = workerIdOf(text);
  const [open, setOpen] = useState(false);
  const line = digestText(text).trim();
  const parsed = parseDigest(line);
  const more = workerId && <span className="digest-more">{open ? '▴ hide' : '▾ full message'}</span>;
  return (
    <div className={`digest ${parsed?.kind ?? ''} ${parsed?.kind === 'ask' && overtaken ? 'answered' : ''} ${workerId ? 'clickable' : ''} ${open ? 'open' : ''}`} title={workerId ? (open ? 'Hide the worker\'s message' : 'Show the worker\'s full message') : text}>
      <div onClick={() => workerId && setOpen((v) => !v)}>
        {parsed?.kind === 'ask' ? (
          <>
            <div className="ask-head">{overtaken ? 'Asked' : 'Needs you'} <span className="from">{parsed.worker}</span></div>
            <div className="ask-q"><Markdown remarkPlugins={[remarkGfm]} components={NEW_TAB_LINKS}>{parsed.question}</Markdown></div>
            <div className="ask-foot">{overtaken ? '' : 'Answer here or in the Inbox.'}{parsed.cost && ` ${parsed.cost}.`}{more}</div>
          </>
        ) : parsed?.kind === 'done' ? (
          <><span className="digest-dot">●</span> <b>{parsed.worker}</b> <span className="verb">finished</span> {parsed.result}{parsed.cost && <span className="digest-cost"> · {parsed.cost}</span>}{more}</>
        ) : parsed?.kind === 'ended' ? (
          <><span className="digest-dot">●</span> <b>{parsed.worker}</b> <span className="verb">ended</span>{more}</>
        ) : (
          <><span className="digest-dot">●</span> {line}{more}</>
        )}
      </div>
      {open && workerId && <WorkerMessage workerId={workerId} at={msg.ts} dir="out" />}
    </div>
  );
}

const SENT_VERB: Record<string, string> = { start_session: 'Started', resume_session: 'Resumed', send_message: 'Sent to' };

/** The Boss starting, resuming or messaging a worker. Click it for the message exactly as the worker received it. */
function Sent({ msg, worker }: { msg: ChatMessage; worker: NonNullable<ChatMessage['worker']> }) {
  const [open, setOpen] = useState(false);
  const verb = SENT_VERB[msg.text.split(' ')[0] ?? ''] ?? 'Sent to';
  return (
    <div className={`digest sent clickable ${open ? 'open' : ''}`} title={open ? 'Hide the message' : 'Show the message exactly as the worker received it'}>
      <div onClick={() => setOpen((v) => !v)}>
        <span className="digest-dot">●</span> <span className="verb">{verb}</span> <b>{worker.name ?? worker.id}</b>
        <span className="digest-more">{open ? '▴ hide' : '▾ message'}</span>
      </div>
      {open && <WorkerMessage workerId={worker.id} at={msg.ts} dir="in" />}
    </div>
  );
}

function ToolGroup({ tools }: { tools: ChatMessage[] }) {
  const names = [...new Set(tools.map((t) => t.text.split(' ')[0]))].slice(0, 4).join(', ');
  return (
    <details className="tools">
      <summary>› {tools.length} {tools.length === 1 ? 'action' : 'actions'}: {names}</summary>
      <ul>{tools.map((t) => <li key={t.id}>{t.text}</li>)}</ul>
    </details>
  );
}

interface Props {
  boss: Session | undefined;
  messages: ChatMessage[];
  onTerminal(): void;
  /** Reuse for a worker's readable view: how to send, how to label its replies, what to show when empty. */
  onSend?: (text: string) => Promise<unknown>;
  agentName?: string;
  emptyHint?: string;
  /** The message box takes keyboard focus whenever this changes. Leave it out to never take focus. */
  focusKey?: number;
}

export function BossChat({ boss, messages, onTerminal, onSend, agentName = 'Boss', emptyHint, focusKey }: Props) {
  const isBoss = boss?.archetype === 'boss';
  const [draft, setDraft] = useState('');
  // Height of the message box; drag the bar above it. Shared by the Boss chat and the session Read views.
  const [inputH, setInputH] = usePersisted('ao.chatInputH', 64);
  const [pending, setPending] = useState<ChatMessage[]>([]);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [dropping, setDropping] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const stick = useRef(true);

  // Files go to disk and the message gets their path. Workers get `@path` (Claude Code's file mention). The Boss gets
  // the bare path: it cannot read files, and an @ mention would load the whole file into its context.
  const attach = async (files: { blob: Blob; name: string }[], label?: string) => {
    if (!boss || !files.length) return;
    setError('');
    setNote(files.length === 1 ? `Attaching ${files[0]!.name}…` : `Attaching ${files.length} files…`);
    try {
      const paths = await Promise.all(files.map((f) => api.upload(boss.id, f.blob, f.name)));
      const refs = paths.map((p) => (isBoss ? p : `@${p}`)).join(' ');
      setDraft((d) => `${d && !/\s$/.test(d) ? `${d} ` : d}${refs} `);
      setNote(label ?? `Attached ${files.map((f) => f.name).join(', ')}`);
    } catch (e) {
      setNote('');
      setError((e as Error).message);
    }
  };

  // Messages I typed that the transcript has not shown yet. Compared without whitespace: sends turn line breaks into
  // spaces, so an exact match failed and a multi-line message stayed stuck at the bottom, under later replies.
  const flat = (t: string) => t.replace(/\s+/g, '');
  const shown = new Set(messages.filter((m) => m.role === 'user').map((m) => flat(m.text)));
  const lastTs = messages.at(-1)?.ts ?? 0;
  const queued = pending.filter((m) => !shown.has(flat(m.text)) && !(lastTs - m.ts > 60_000));
  const items = group([...messages, ...queued]);
  const overtaken = overtakenQuestions(items);

  useEffect(() => {
    if (stick.current) endRef.current?.scrollIntoView({ block: 'end' });
  }, [items.length]);

  useEffect(() => {
    if (focusKey !== undefined) inputRef.current?.focus();
  }, [focusKey]);

  const send = () => {
    const text = draft.trim();
    if (!text) return;
    setDraft('');
    setError('');
    setNote('');
    setPending((p) => [...p, { id: `p${Date.now()}`, ts: Date.now(), role: 'user', text }]);
    stick.current = true;
    void (onSend ?? api.bossSend)(text).catch((e: Error) => setError(e.message));
  };

  if (!boss && !onSend) {
    return (
      <div className="boss-empty">
        <p>The Boss is not running.</p>
        <button onClick={() => void api.boss()}>Start Boss</button>
      </div>
    );
  }

  return (
    <div className="boss-chat">
      <div
        className="boss-list"
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
      >
        {items.length === 0 && (
          <p className="muted pad">
            {emptyHint ?? 'Tell the Boss what you want done. It finds the repo, resumes or starts sessions, and reports back.'}
            {boss?.status === 'question' && ' It is waiting for you in the Inbox.'}
          </p>
        )}
        {items.map((it, i) => {
          if (it.kind === 'tools') return <ToolGroup key={it.id} tools={it.tools} />;
          const m = it.msg;
          if (m.role === 'tool' && m.worker) return <Sent key={m.id} msg={m} worker={m.worker} />;
          if (m.role === 'system') {
            return splitDigest(m.text).map((part, j) => <Digest key={`${m.id}:${j}`} msg={m} text={part} overtaken={overtaken.has(`${m.id}:${j}`)} />);
          }
          const prev = items[i - 1];
          const cont = prev?.kind === 'msg' && prev.msg.role === m.role;
          return (
            <div key={m.id} className={`msg ${m.role} ${cont ? 'cont' : ''}`} title={time(m.ts)}>
              {m.role === 'assistant' && !cont && <div className="who">{agentName} <span>{time(m.ts)}</span></div>}
              <div className="bubble">
                {m.role === 'assistant' ? (
                  <div className="md">
                    <Markdown remarkPlugins={[remarkGfm]} components={NEW_TAB_LINKS}>
                      {m.text}
                    </Markdown>
                  </div>
                ) : (
                  <div className="plain">{m.text}</div>
                )}
              </div>
            </div>
          );
        })}
        {boss?.status === 'working' && <div className="msg typing"><span /><span /><span /></div>}
        <div ref={endRef} />
      </div>
      {boss?.status === 'question' && (
        <div className="boss-banner">
          {isBoss || !boss.activity.startsWith('Asked:')
            ? `${isBoss ? 'The Boss' : 'This session'} is waiting on a prompt. Answer it in the Inbox, or open the terminal.`
            : 'This session asked you something. Answer below or in the Inbox.'}
        </div>
      )}
      {error && <div className="boss-banner error">{error}</div>}
      <HSplitter onDrag={(dy) => setInputH((h) => Math.max(44, Math.min(window.innerHeight * 0.6, h - dy)))} />
      {note && <div className="attach-note muted small">{note}</div>}
      <form
        className={`boss-input ${dropping ? 'dropping' : ''}`}
        onSubmit={(e) => { e.preventDefault(); send(); }}
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes('Files')) return;
          e.preventDefault();
          setDropping(true);
        }}
        onDragLeave={() => setDropping(false)}
        onDrop={(e) => {
          if (!e.dataTransfer.files.length) return;
          e.preventDefault();
          setDropping(false);
          void attach([...e.dataTransfer.files].map((f) => ({ blob: f, name: f.name })));
        }}
      >
        <button type="button" className="attach-btn ghost" onClick={() => fileRef.current?.click()} title="Attach files (or drop them here, or paste an image)">+</button>
        <input
          ref={fileRef}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            e.target.value = '';
            void attach(files.map((f) => ({ blob: f, name: f.name })));
          }}
        />
        <textarea
          ref={inputRef}
          style={{ height: inputH }}
          value={draft}
          rows={2}
          placeholder={`Message ${isBoss || !boss ? 'the Boss' : boss.name} (Enter to send, Shift+Enter for a new line, + or drop to attach)`}
          onChange={(e) => setDraft(e.target.value)}
          onPaste={(e) => {
            const files = [...e.clipboardData.files];
            if (files.length) {
              e.preventDefault();
              void attach(files.map((f, i) => ({ blob: f, name: f.name || `pasted-${i + 1}.png` })));
              return;
            }
            const text = e.clipboardData.getData('text/plain');
            const lines = text.split('\n').length;
            if (text.length > LONG_PASTE_CHARS || lines > LONG_PASTE_LINES) {
              e.preventDefault();
              void attach([{ blob: new Blob([text], { type: 'text/plain' }), name: 'pasted-text.md' }],
                `Long paste saved as a file (${lines.toLocaleString()} lines, ${text.length.toLocaleString()} characters)`);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              send();
            }
          }}
        />
        <div className="boss-actions">
          <button type="submit" disabled={!draft.trim()}>Send</button>
          <button type="button" className="ghost small" onClick={onTerminal} title="Show the real Claude terminal">Terminal</button>
        </div>
      </form>
    </div>
  );
}

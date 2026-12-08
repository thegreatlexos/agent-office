import { useEffect, useMemo, useState } from 'react';
import type { PaneInfo, Session } from '@ao/shared';
import { api } from './api';
import { composeAnswers, parseQuestions, type Question } from './questions';

/** A plain-text question a session asked, and the user's answers to it. */
export interface Answers {
  /** What the session wrote last, with the question in it. */
  message: string;
  /** Its numbered questions; empty when it asked one question in prose. */
  questions: Question[];
  /** The session's activity without "Asked: ": a one-line form of the question. */
  summary: string;
  answers: string[];
  setAnswer(i: number, text: string): void;
  extra: string;
  setExtra(text: string): void;
  hasAnswer: boolean;
  /** True for 8 s after sending; the answer can then be changed and sent again if the session still waits. */
  sending: boolean;
  error: string;
  /** Sends the answers to the session as the user's own words. */
  send(): void;
}

/**
 * Loads the session's last message (retrying while the server restarts) and keeps the user's answers to its
 * questions. Every place that answers a plain-text question uses this hook, so the text sent is composed the same way.
 */
export function useAnswers(session: Session): Answers {
  const [pane, setPane] = useState<PaneInfo | null>(null);
  const [answers, setAnswers] = useState<string[]>([]);
  const [extra, setExtra] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    let timer = 0;
    const load = (attempt: number) => void api.pane(session.id)
      .then((p) => { if (alive) { setPane(p); setError(''); } })
      .catch((e: Error) => {
        if (!alive) return;
        setError(e.message);
        if (attempt < 20) timer = window.setTimeout(() => load(attempt + 1), 2000);
      });
    load(0);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [session.id, session.lastEventAt]);

  const message = pane?.lastMessage ?? '';
  const questions = useMemo(() => parseQuestions(message), [message]);
  const hasAnswer = answers.some((a) => a.trim()) || extra.trim() !== '';
  const send = () => {
    if (!hasAnswer || sending) return;
    const text = questions.length ? composeAnswers(questions, answers, extra) : extra.trim();
    setSending(true);
    setError('');
    void api.send(session.id, text).then(() => window.setTimeout(() => setSending(false), 8000)).catch((e: Error) => {
      setError(e.message);
      setSending(false);
    });
  };
  return {
    message, questions, summary: session.activity.replace(/^Asked:\s*/, ''), answers,
    setAnswer: (i, t) => setAnswers((a) => { const next = [...a]; next[i] = t; return next; }),
    extra, setExtra, hasAnswer, sending, error, send,
  };
}

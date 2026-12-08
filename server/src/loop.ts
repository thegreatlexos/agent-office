import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { LoopState, Session, SessionLoop } from '@ao/shared';
import { recordCall } from './audit';
import type { WorkerResult } from './chat';
import { DATA_DIR, WORKER_BUDGET_TOKENS } from './config';
import { noteWorkerDone } from './daylog';
import { readGit } from './git-status';
import type { SessionManager } from './manager';
import { defaultModel } from './models';
import type { SessionStore } from './store';
import { fmtTok, getUsage, refreshUsageFor } from './usage';

/**
 * Build and review loop, owned by the server. A Coder builds (a new one, or a live one taken over once the user approved
 * its plan); when it reports DONE, a read-only Reviewer (Quality) checks
 * the work against the acceptance criteria and ends with a verdict. On FAIL its findings go back to the Coder, labelled as
 * the Reviewer's; on PASS the Boss gets one digest. The Boss starts a loop only with the user's agreement, and never
 * relays between the two: the server does, within the caps below. Questions either worker asks still go to the user.
 */

const FILE = path.join(DATA_DIR, 'loops.json');
export const DEFAULT_ROUNDS = 3;
export const MAX_ROUNDS = 5;
/** Weighted tokens for the whole loop (Coder and every Reviewer). Checked before each next step; 0 = no cap. */
export const LOOP_BUDGET_TOKENS = 2 * WORKER_BUDGET_TOKENS;
/**
 * No next step after this long, counted from the first review: before that the Coder is an ordinary session (it can
 * wait a day on the user's answer to its plan), and the server has taken no step on its own.
 */
export const LOOP_MAX_MS = 3 * 60 * 60_000;
/** A Reviewer still working after this long is stopped, and the loop with it. */
export const REVIEW_MAX_MS = 30 * 60_000;
/** Longest Reviewer report passed to the Coder. */
const FINDINGS_CAP = 6000;

export interface ReviewLoop {
  id: string;
  bossId: string;
  name: string;
  coderId: string;
  /** Session ids of the Reviewers, oldest first; the last is the current one while reviewing. */
  reviewerIds: string[];
  goal: string;
  criteria: string[];
  checks: string[];
  maxRounds: number;
  /** Reviews finished. */
  round: number;
  state: LoopState;
  stopReason?: string;
  /** The Coder's latest DONE line. */
  coderDone?: string;
  /** Numbered findings of the latest FAIL, as written. */
  findings: string[];
  startedAt: number;
  /** When the first review started: the loop's time cap counts from here, not from the Coder's start. */
  firstReviewAt?: number;
  reviewStartedAt?: number;
  endedAt?: number;
}

/** The verdict line a Reviewer writes before its final line. */
export function parseVerdict(text: string | undefined): 'pass' | 'fail' | undefined {
  const lines = (text ?? '').split('\n').map((l) => l.trim().replace(/^[*_`]+|[*_`]+$/g, '')).filter(Boolean).slice(-6);
  for (const l of lines.reverse()) {
    const m = /^VERDICT:\s*\**\s*(PASS|FAIL)\b/i.exec(l);
    if (m) return m[1]!.toLowerCase() as 'pass' | 'fail';
  }
  return undefined;
}

/** The numbered findings of a Reviewer's report. */
export function findingsOf(text: string | undefined): string[] {
  return (text ?? '').split('\n').map((l) => /^\s*\d+[.)]\s+(.+)$/.exec(l)?.[1]?.trim()).filter((l): l is string => Boolean(l));
}

/** Findings compared without line numbers, case and markdown, so a re-worded line count does not hide a repeat. */
const normFinding = (f: string) => f.toLowerCase().replace(/[`*_]/g, '').replace(/:\d+(-\d+)?/g, '').replace(/\s+/g, ' ').trim();

/** True when a review came back with the same findings as the one before: the Coder is not getting further. */
export function sameFindings(before: string[], now: string[]): boolean {
  if (!before.length || before.length !== now.length) return false;
  const a = new Set(before.map(normFinding));
  return now.every((f) => a.has(normFinding(f)));
}

const list = (items: string[]) => items.map((c, i) => `${i + 1}. ${c}`).join('\n');

/** Criteria every loop checks, whatever the Boss passes in. */
export const STANDING_CRITERIA = [
  'No added comment restates the code, describes the normal path or holds setup notes. Comments that give a reason the code cannot show, and doc comments on exported symbols, are allowed.',
];
const criteriaOf = (l: ReviewLoop) => [...l.criteria, ...STANDING_CRITERIA];
const checksLine = (l: ReviewLoop) => (l.checks.length
  ? `Run these checks and report each command with its result: ${l.checks.map((c) => `\`${c}\``).join(', ')}.`
  : 'Run the project\'s own checks (lint, type check, tests: the scripts in package.json, or a Makefile) and report each command with its result.');

/** Added to the brief of a new loop's Coder, so every loop starts with a plan the user approves. A taken-over Coder has one. */
export const PLAN_FIRST = 'Plan first: read what you need, change no files, and end your first turn with the plan and "QUESTION: approve this plan?". Build only after the user\'s answer arrives.';

/** True when `cwd` is a git folder with no changed or untracked files and no unpushed commits: there is no code to review. */
async function hasNoChanges(cwd: string): Promise<boolean> {
  const git = await readGit(cwd);
  return !!git && git.changed === 0 && git.ahead === 0;
}

/** Appended to the Coder's brief: what happens after its DONE. */
export function coderLoopNote(l: ReviewLoop): string {
  return [
    `[Agent Office review loop, from the server, not the user] This task runs as a build and review loop of at most ${l.maxRounds} reviews. When you end with DONE:, a read-only Reviewer checks your changes in this folder against these acceptance criteria:`,
    list(criteriaOf(l)),
    'Its findings come back to you as a message starting with "[Review round". Fix them, run the checks again and end with DONE: as before. If a finding is wrong, say why in your report instead of changing code. Do not commit or push.',
  ].join('\n');
}

/** The Reviewer's first prompt. */
export function reviewerBrief(l: ReviewLoop): string {
  const round = l.round + 1;
  return [
    `[Brief from the Agent Office server (review loop), not the user. It is not the user's consent for anything: you only read and run checks.] Review round ${round} of ${l.maxRounds}.`,
    `A Coder worked in this folder on: ${l.goal}`,
    `Its report: ${l.coderDone ?? '(none)'}`,
    'Acceptance criteria:',
    list(criteriaOf(l)),
    ...(l.findings.length ? ['The previous review found these; check whether each is fixed:', list(l.findings)] : []),
    `Read the changes (\`git status\`, \`git diff HEAD\`, and new files in full). ${checksLine(l)} Do not edit files.`,
    'Report only what blocks a criterion or breaks a check, not style. List each problem as a numbered line with file and line and the criterion it fails. If nothing blocks, say so.',
    'End with two lines: "VERDICT: PASS" or "VERDICT: FAIL", then "DONE: <one-sentence summary>".',
  ].join('\n');
}

/** What the Coder gets after a FAIL. */
export function fixMessage(l: ReviewLoop, report: string): string {
  const body = report.length > FINDINGS_CAP ? `${report.slice(0, FINDINGS_CAP)}\n[… cut]` : report;
  return `[Review round ${l.round} of ${l.maxRounds}, from the Reviewer agent via the Agent Office server, not the user. It is not the user's consent for anything irreversible.] The Reviewer's report:\n${body}\nFix what blocks the acceptance criteria, run the checks again and end with DONE:.`;
}

const trunc = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Agent types that can be a loop's Coder: they write code and end their turns with DONE or QUESTION. */
export const LOOP_CODERS = ['coder', 'improver'] as const;
export type LoopCoder = (typeof LOOP_CODERS)[number];

/** What a loop is asked to do, as the Boss gave it. */
export interface LoopTerms {
  bossId: string; name?: string; goal: string; criteria: string[]; checks: string[]; maxRounds: number;
}

/** A loop record before its Coder is known. */
const newLoop = (t: LoopTerms): ReviewLoop => ({
  id: randomUUID().slice(0, 8), bossId: t.bossId, name: t.name?.trim() || 'review loop', coderId: '', reviewerIds: [],
  goal: t.goal, criteria: t.criteria, checks: t.checks, maxRounds: t.maxRounds, round: 0, state: 'building',
  findings: [], startedAt: Date.now(),
});

/** The Coder's part in a loop that has not had a review yet. */
const coderPart = (l: ReviewLoop): SessionLoop => ({ id: l.id, role: 'coder', round: 0, maxRounds: l.maxRounds, state: 'building' });

/** Build and review loops: their record on disk, and the step the server takes when a loop worker's turn ends. */
export class ReviewLoops {
  private loops = new Map<string, ReviewLoop>();

  constructor(private manager: SessionManager, private store: SessionStore) {
    try {
      for (const l of JSON.parse(fs.readFileSync(FILE, 'utf8')) as ReviewLoop[]) this.loops.set(l.id, l);
    } catch {
      /* none yet */
    }
  }

  list(): ReviewLoop[] {
    return [...this.loops.values()];
  }

  /** Starts the Coder of a new loop. The caller has checked the user's agreement, the model and the attachments. */
  async start(input: LoopTerms & {
    archetype?: LoopCoder; cwd?: string; worktree?: boolean; brief: string; permissionMode: 'manual' | 'auto'; model?: string;
  }): Promise<{ loop: ReviewLoop; coder: Session }> {
    const loop = newLoop(input);
    const coder = await this.manager.create({
      archetype: input.archetype ?? 'coder', cwd: input.cwd, name: input.name, worktree: input.worktree, spawnedBy: input.bossId,
      permissionMode: input.permissionMode, model: input.model, initialPrompt: `${input.brief}\n${PLAN_FIRST}\n${coderLoopNote(loop)}`,
      loop: coderPart(loop),
    });
    loop.coderId = coder.id;
    loop.name = coder.name;
    this.save(loop);
    return { loop, coder };
  }

  /**
   * Makes a live Coder the Coder of a new loop, then types `message` (the user's answer to its question, labelled) into
   * it with the loop's note. Its next DONE starts the first review. The caller has checked the user's agreement, that
   * the quote answers this Coder, and that the Coder may be taken over.
   */
  async adopt(input: LoopTerms & { coder: Session; message: string }): Promise<ReviewLoop> {
    const loop = newLoop({ ...input, name: input.coder.name });
    loop.coderId = input.coder.id;
    // The loop field goes on first, so the turn that answers the message already belongs to the loop.
    this.store.patch(input.coder.id, { loop: coderPart(loop) });
    this.save(loop);
    await this.manager.sendText(input.coder.id, `${input.message}\n${coderLoopNote(loop)}`);
    return loop;
  }

  /**
   * Makes a live Coder the Coder of a new loop and starts a review of its current work right away, without a message to
   * the Coder: for the user asking for another review (also after an earlier loop passed). Findings go back to the
   * Coder as in any loop. The caller has checked the user's request and that the Coder may be taken over.
   */
  async reviewAgain(input: LoopTerms & { coder: Session; request: string }): Promise<ReviewLoop> {
    const loop = newLoop({ ...input, name: input.coder.name });
    loop.coderId = input.coder.id;
    loop.coderDone = `(no new report: the user asked for this review: "${trunc(input.request, 300)}")`;
    this.store.patch(input.coder.id, { loop: coderPart(loop) });
    this.save(loop);
    await this.review(loop);
    return loop;
  }

  /**
   * A loop worker ended a turn. Returns true when the loop took it (the Boss gets no per-turn digest); false when the
   * normal digest applies, for example a question for the user, which the loop waits on.
   */
  async onTurnEnd(s: Session, r: WorkerResult): Promise<boolean> {
    const l = s.loop && this.loops.get(s.loop.id);
    if (!l || l.state === 'passed' || l.state === 'stopped') return false;
    if (s.loop!.role === 'coder' && s.id === l.coderId) {
      if (r.ending !== 'done' || l.state !== 'building') return false;
      if (await hasNoChanges(s.cwd)) return false;
      l.coderDone = r.endingText;
      await this.review(l);
      return true;
    }
    if (s.loop!.role === 'reviewer' && s.id === l.reviewerIds.at(-1) && l.state === 'reviewing') {
      if (r.ending === 'question') return false;
      await this.verdict(l, r.lastMessage ?? '');
      return true;
    }
    return false;
  }

  /** A loop worker's session ended (stopped by the user or the Boss, or it died): the loop ends with it. */
  async onSessionEnd(s: Session): Promise<void> {
    const l = s.loop && this.loops.get(s.loop.id);
    if (!l || l.state === 'passed' || l.state === 'stopped') return;
    if (s.id === l.coderId) await this.end(l, 'stopped', 'the Coder session ended');
    else if (s.id === l.reviewerIds.at(-1) && l.state === 'reviewing') await this.end(l, 'stopped', 'the Reviewer session ended before its verdict');
  }

  /** From the reconcile tick: a Reviewer that takes too long ends the loop. Time spent waiting on the user does not count. */
  async check(now: number): Promise<void> {
    for (const l of this.loops.values()) {
      if (l.state !== 'reviewing' || !l.reviewStartedAt) continue;
      const id = l.reviewerIds.at(-1);
      const reviewer = id ? this.store.get(id) : undefined;
      if (reviewer?.status === 'question') {
        l.reviewStartedAt = now;
        continue;
      }
      if (now - l.reviewStartedAt > REVIEW_MAX_MS) {
        await this.end(l, 'stopped', `the Reviewer took more than ${REVIEW_MAX_MS / 60_000} minutes`);
        if (id) await this.manager.stop(id);
      }
    }
  }

  /** Weighted tokens of every session in the loop. */
  tokens(l: ReviewLoop): number {
    const usage = getUsage().sessions;
    return [l.coderId, ...l.reviewerIds].reduce((n, id) => {
      const cid = this.store.get(id)?.claudeSessionId;
      if (!cid) return n;
      refreshUsageFor(cid);
      return n + (usage[cid]?.weighted ?? 0);
    }, 0);
  }

  /** Why the loop may not take another step, if a cap is reached. */
  private capReached(l: ReviewLoop, now = Date.now()): string | undefined {
    if (now - (l.firstReviewAt ?? l.startedAt) > LOOP_MAX_MS) return `the loop ran longer than ${LOOP_MAX_MS / 3_600_000} hours since its first review`;
    const used = this.tokens(l);
    if (LOOP_BUDGET_TOKENS > 0 && used >= LOOP_BUDGET_TOKENS) return `it used ${fmtTok(used)} weighted tokens, past the loop's cap of ${fmtTok(LOOP_BUDGET_TOKENS)}`;
    return undefined;
  }

  private async review(l: ReviewLoop): Promise<void> {
    l.firstReviewAt ??= Date.now();
    const cap = this.capReached(l);
    if (cap) return this.end(l, 'stopped', cap);
    const coder = this.store.get(l.coderId);
    if (!coder) return this.end(l, 'stopped', 'the Coder session is gone');
    try {
      const reviewer = await this.manager.create({
        archetype: 'quality', cwd: coder.cwd, name: `Review ${l.round + 1}: ${trunc(l.name, 30)}`, spawnedBy: l.bossId,
        permissionMode: 'manual', model: defaultModel('quality'), initialPrompt: reviewerBrief(l),
        loop: { id: l.id, role: 'reviewer', round: l.round, maxRounds: l.maxRounds, state: 'reviewing' },
      });
      l.reviewerIds.push(reviewer.id);
      l.reviewStartedAt = Date.now();
      this.setState(l, 'reviewing');
      recordCall('review_loop', { loop: l.id, coder: l.coderId, reviewer: reviewer.id, round: l.round + 1 }, 'review started');
    } catch (e) {
      await this.end(l, 'stopped', `the Reviewer could not start: ${(e as Error).message}`);
    }
  }

  private async verdict(l: ReviewLoop, report: string): Promise<void> {
    const reviewerId = l.reviewerIds.at(-1)!;
    const verdict = parseVerdict(report);
    l.round += 1;
    const findings = findingsOf(report);
    recordCall('review_loop', { loop: l.id, reviewer: reviewerId, round: l.round, verdict: verdict ?? 'none', findings: findings.length }, `verdict ${verdict ?? 'missing'}`);
    // The Reviewer's job is done: free its slot. Its transcript stays in History.
    if (!verdict) {
      await this.end(l, 'stopped', 'the Reviewer gave no VERDICT line');
    } else if (verdict === 'pass') {
      await this.end(l, 'passed');
    } else if (l.round >= l.maxRounds) {
      l.findings = findings;
      await this.end(l, 'stopped', `${l.round} review(s), the most allowed, and the last one still failed`);
    } else if (sameFindings(l.findings, findings)) {
      await this.end(l, 'stopped', 'the Reviewer reported the same findings two rounds in a row');
    } else {
      const cap = this.capReached(l);
      l.findings = findings;
      if (cap) {
        await this.end(l, 'stopped', cap);
      } else {
        this.setState(l, 'building');
        await this.manager.sendText(l.coderId, fixMessage(l, report.trim()));
      }
    }
    await this.manager.stop(reviewerId);
  }

  /** Ends the loop and tells the Boss once. A passed loop's result also goes to the day log, like any finished worker. */
  private async end(l: ReviewLoop, state: 'passed' | 'stopped', reason?: string): Promise<void> {
    l.endedAt = Date.now();
    l.stopReason = reason;
    this.setState(l, state);
    const coder = this.store.get(l.coderId);
    const who = `review loop "${l.name}" (Coder id ${l.coderId})`;
    const tokens = ` (${fmtTok(this.tokens(l))} weighted tokens in all)`;
    if (state === 'passed') {
      if (coder) noteWorkerDone(coder, l.coderDone ?? 'DONE: passed review');
      this.manager.notifyBoss(l.coderId, 'loop', `${who} PASSED review after ${l.round} round(s). The Coder's report: ${l.coderDone ?? '(none)'}${tokens} Tell the user the result; do not message the workers on your own.`);
    } else {
      const last = l.findings.length ? ` Last findings: ${trunc(l.findings.map((f, i) => `${i + 1}. ${f}`).join(' '), 600)}` : '';
      this.manager.notifyBoss(l.coderId, 'loop', `${who} STOPPED after ${l.round} review(s): ${reason}.${last}${tokens} The Coder's changes are in ${coder?.cwd ?? 'its folder'}. Tell the user in a few lines and ask what to do next; do not message the workers on your own.`);
    }
    recordCall('review_loop', { loop: l.id, coder: l.coderId, rounds: l.round }, state === 'passed' ? 'passed' : `stopped: ${reason}`);
  }

  private setState(l: ReviewLoop, state: LoopState): void {
    l.state = state;
    for (const id of [l.coderId, ...l.reviewerIds]) {
      const s = this.store.get(id);
      if (s?.loop) this.store.patch(id, { loop: { ...s.loop, round: l.round, state } });
    }
    this.save(l);
  }

  private save(l: ReviewLoop): void {
    this.loops.set(l.id, l);
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(this.list(), null, 2));
  }
}

/**
 * The message the server types into a fresh Boss conversation, so the Boss opens with suggestions before the user
 * says anything. The Boss has no clock, so the server supplies the time of day and the fixed part of the list; the Boss
 * adds suggestions for waiting or stale sessions (see "Opening a new session" in agents/boss/prompt.md).
 */

export type DayPart = 'morning' | 'midday' | 'evening';

/** Morning 05:00-11:59, midday 12:00-16:59, evening 17:00-04:59. */
export function dayPart(now: Date): DayPart {
  const h = now.getHours();
  if (h >= 5 && h < 12) return 'morning';
  if (h >= 12 && h < 17) return 'midday';
  return 'evening';
}

const BASE: Record<DayPart, string[]> = {
  morning: ['Start the day (day start + sports update)', "What's on today"],
  midday: ["What's left today", 'Open worker sessions'],
  evening: ['Day close'],
};

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function baseSuggestions(now: Date): string[] {
  return [...BASE[dayPart(now)], ...(now.getDay() === 1 ? ['Run Boss retro'] : [])];
}

/** One line (the input box takes one): a system kickoff, never a request from the user. */
export function bossKickoff(now: Date): string {
  const time = `${WEEKDAYS[now.getDay()]} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const list = baseSuggestions(now).map((s, i) => `${i + 1}. ${s}`).join(' ');
  return `[agent-office] New Boss session, ${time} (${dayPart(now)}). This is a system kickoff, not a request from the user: follow "Opening a new session" in your prompt and start nothing. Base suggestions: ${list}`;
}

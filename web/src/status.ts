import type { SessionStatus } from '@ao/shared';

export const STATUS_COLOR: Record<SessionStatus, number> = {
  working: 0x22c55e,
  question: 0xf59e0b,
  idle: 0x60a5fa,
  stale: 0x8b929c,
  ended: 0x8b929c,
  error: 0xef4444,
};

export const STATUS_LABEL: Record<SessionStatus, string> = {
  working: 'Working',
  question: 'Needs you',
  idle: 'Ready',
  stale: 'Stale',
  ended: 'Ended',
  error: 'Error',
};

export const css = (n: number) => `#${n.toString(16).padStart(6, '0')}`;

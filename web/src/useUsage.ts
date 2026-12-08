import type { UsageSummary } from '@ao/shared';
import { usePolled } from './usePolled';

/** Token usage of all Claude Code sessions, refreshed every 10 s. */
export const useUsage = (): UsageSummary | null => usePolled<UsageSummary>('/api/usage', 10_000);

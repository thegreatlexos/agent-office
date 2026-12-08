import { useEffect, useMemo, useRef, useState } from 'react';
import type { Session, SessionStatus } from '@ao/shared';
import { usePersisted } from './usePersisted';

type Permission = NotificationPermission | 'unsupported';

let audio: AudioContext | undefined;
function chime(): void {
  try {
    audio ??= new AudioContext();
    void audio.resume();
    const t = audio.currentTime;
    [880, 1175].forEach((freq, i) => {
      const osc = audio!.createOscillator();
      const gain = audio!.createGain();
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t + i * 0.14);
      gain.gain.exponentialRampToValueAtTime(0.18, t + i * 0.14 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.14 + 0.22);
      osc.connect(gain).connect(audio!.destination);
      osc.start(t + i * 0.14);
      osc.stop(t + i * 0.14 + 0.25);
    });
  } catch {
    /* audio blocked until the first user gesture */
  }
}

export type AlertEvent = 'needs' | 'done';
export type AlertChannel = 'sound' | 'popup';
export type AlertPrefs = Record<AlertEvent, Record<AlertChannel, boolean>>;

const DEFAULT_PREFS: AlertPrefs = { needs: { sound: true, popup: true }, done: { sound: false, popup: true } };

/** Carries the two old toggles over: "Sound" was the needs-you chime, "Also when done" a pop-up for finished turns. */
function legacyPrefs(): AlertPrefs {
  try {
    const sound = localStorage.getItem('ao.alertSound');
    const done = localStorage.getItem('ao.alertDone');
    return {
      needs: { sound: sound === null ? true : sound === 'true', popup: true },
      done: { sound: false, popup: done === null ? true : done === 'true' },
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

/** A pop-up is skipped only while you are looking at that very session: window focused and its tab open. */
export function popupWanted(windowFocused: boolean, activeId: string | null, sessionId: string): boolean {
  return !(windowFocused && activeId === sessionId);
}

export interface Alerts {
  permission: Permission;
  prefs: AlertPrefs;
  setPref(event: AlertEvent, channel: AlertChannel, v: boolean): void;
  enable(): void;
}

/** Sound, desktop pop-up and tab-title badge when a session needs you or finishes a turn, set per event. */
export function useAlerts(sessions: Session[], loaded: boolean, onOpen: (id: string) => void, activeId: string | null): Alerts {
  const initial = useMemo(() => legacyPrefs(), []);
  const [prefs, setPrefs] = usePersisted<AlertPrefs>('ao.alerts', initial);
  const [permission, setPermission] = useState<Permission>(() => ('Notification' in window ? Notification.permission : 'unsupported'));
  const prev = useRef<Map<string, SessionStatus> | null>(null);
  const openRef = useRef(onOpen);
  const activeRef = useRef(activeId);
  useEffect(() => {
    openRef.current = onOpen;
    activeRef.current = activeId;
  }, [onOpen, activeId]);

  const popup = (title: string, body: string, sessionId: string): void => {
    const n = new Notification(title, { body, tag: sessionId });
    n.onclick = () => {
      window.focus();
      openRef.current(sessionId);
    };
  };

  useEffect(() => {
    if (!loaded) return;
    const before = prev.current;
    prev.current = new Map(sessions.map((s) => [s.id, s.status]));
    if (!before) return; // first snapshot only primes the state, so a reload never rings
    for (const s of sessions) {
      const was = before.get(s.id);
      if (was === s.status) continue;
      const needsYou = s.status === 'question' || s.status === 'error';
      const done = s.status === 'idle' && was === 'working';
      if (!needsYou && !done) continue;
      const p = needsYou ? prefs.needs : prefs.done;
      if (p.sound) chime();
      if (p.popup && permission === 'granted' && popupWanted(document.hasFocus(), activeRef.current, s.id)) {
        popup(needsYou ? `${s.name} needs you` : `${s.name} is done`, s.activity, s.id);
      }
    }
  }, [sessions, loaded, prefs, permission]);

  useEffect(() => {
    const n = sessions.filter((s) => s.status === 'question').length;
    document.title = n ? `(${n}) Agent Office` : 'Agent Office';
  }, [sessions]);

  return {
    permission,
    prefs,
    setPref: (event, channel, v) => setPrefs((p) => ({ ...p, [event]: { ...p[event], [channel]: v } })),
    enable: () => {
      if (!('Notification' in window)) return;
      void Notification.requestPermission().then(setPermission);
      chime(); // also unlocks audio
    },
  };
}

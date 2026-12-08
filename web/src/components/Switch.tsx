/** An on/off switch: for independent settings, where checkboxes read like a choice between options. */
export function Switch({ on, onChange, label, title }: { on: boolean; onChange(v: boolean): void; label: string; title?: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} className={`switch ${on ? 'on' : ''}`} title={title} onClick={() => onChange(!on)}>
      <span className="switch-track"><span className="switch-knob" /></span>
      <span className="switch-label">{label}</span>
    </button>
  );
}

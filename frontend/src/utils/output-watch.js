export function watchOutput({ mediaDevices, document, window, getElements, pause, onChange }) {
  let selected = 'default', epoch = 0, eq = 0, disposed = false, alerted = false, outputs = [];
  const supported = typeof HTMLMediaElement !== 'undefined' && typeof HTMLMediaElement.prototype.setSinkId === 'function';
  const expl = (id) => !!id && id !== 'default';
  const els = () => getElements() || [];
  const alive = (ep) => !disposed && ep === epoch;
  const emit = () => onChange({ outputs, selected, supported });
  const lose = () => {
    for (const el of els()) el.muted = true;
    if (!alerted) { alerted = true; pause(); }
  };

  // Browser routing promises may complete out of order. Serialize by element so
  // the most recent selection always owns the final physical route.
  const pending = new WeakMap()
  function sink(el, id, ep) {
    const next = (pending.get(el) || Promise.resolve()).then(() => setOutput(el, id, ep))
    pending.set(el, next)
    return next
  }

  async function setOutput(el, id, ep) {
    if (!alive(ep)) return false;
    if (!supported) {
      if (expl(id)) lose();
      return !expl(id);
    }
    try {
      await el.setSinkId(expl(id) ? id : "");
      return alive(ep);
    } catch {
      if (alive(ep)) lose();
      return false;
    }
  }

  const applyAll = (id, ep) => Promise.all(els().map((el) => sink(el, id, ep))).then((r) => r.every(Boolean));

  async function enumerate() {
    const q = ++eq;
    try {
      const outs = [];
      for (const d of await mediaDevices.enumerateDevices()) {
        if (d.kind === 'audiooutput') outs.push({ deviceId: d.deviceId, label: d.label });
      }
      return { q, outs, err: false };
    } catch {
      return { q, outs: null, err: true };
    }
  }

  async function refresh() {
    if (disposed) return;
    const ep = epoch;
    const { q, outs, err } = await enumerate();
    if (disposed || q !== eq) return;
    if (err) { if (expl(selected)) lose(); return; }
    outputs = outs;
    emit();
    if (expl(selected) && !outs.some((o) => o.deviceId === selected)) { lose(); return; }
    if (expl(selected) && !await applyAll(selected, ep) && alive(ep)) lose();
  }

  async function select(id) {
    if (disposed) return false;
    const ep = ++epoch;
    selected = id || 'default';
    alerted = false;
    emit();
    const { q, outs, err } = await enumerate();
    if (!alive(ep)) return false;
    if (err && expl(selected)) { lose(); return false; }
    if (q === eq && outs) { outputs = outs; emit(); }
    if (expl(selected) && (!supported || !outs.some((o) => o.deviceId === selected))) {
      lose();
      return false;
    }
    const ok = await applyAll(selected, ep);
    if (!alive(ep) || alerted) return false;
    if (!ok) { lose(); return false; }
    return true;
  }

  function apply(el) {
    if (disposed) return false;
    if (!expl(selected)) return true;
    el.muted = true;
    return !alerted && sink(el, selected, epoch);
  }

  function vis() {
    if (document.visibilityState === 'visible') refresh();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    epoch++;
    mediaDevices?.removeEventListener?.('devicechange', refresh);
    window.removeEventListener('pageshow', refresh);
    document.removeEventListener('visibilitychange', vis);
  }

  mediaDevices?.addEventListener?.('devicechange', refresh);
  window.addEventListener('pageshow', refresh);
  document.addEventListener('visibilitychange', vis);
  refresh();
  return { refresh, select, apply, dispose, get selected() { return selected; } };
}

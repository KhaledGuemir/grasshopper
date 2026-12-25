/* Silence while the page cannot be seen.
 *
 *   pauseAudioWhenHidden(document, () => AC);
 *
 * The ambient bed and the car engine are endless nodes whose gains only move
 * inside the frame loop, and a hidden page gets no frames: without this they
 * would drone on at their last level. The whole AudioContext is suspended
 * instead, so its clock stops and everything carries on where it was. Mute is
 * a gain inside the graph and is not touched. A context the browser itself
 * keeps suspended (no input yet) stays that way: resume() is only a request.
 */
export function pauseAudioWhenHidden(doc, getContext) {
  const sync = () => {
    const AC = getContext();
    if (!AC || AC.state === 'closed') return;
    try {
      const p = doc.hidden ? AC.suspend() : AC.resume();
      if (p && p.catch) p.catch(() => {});
    } catch (_) {}
  };
  doc.addEventListener('visibilitychange', sync);
  return () => doc.removeEventListener('visibilitychange', sync);
}

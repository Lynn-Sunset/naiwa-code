import { beginReview, finishReview, saveReview } from './review.mjs';
import { plain, showTool } from './terminal.mjs';

export async function runTurn(runtime, prompt, ui, sound) {
  const session = runtime.current;
  const display = ui?.notify ?? showTool;
  const preparation = new AbortController();
  const signal = runtime.lifetime ? AbortSignal.any([preparation.signal, runtime.lifetime.signal]) : preparation.signal;
  let activeTurn, sawTurn = false, stopRequested = false, sentFor, finished = false;
  function sendStop() {
    if (!stopRequested || finished || activeTurn == null || sentFor === activeTurn) return;
    const turn = sentFor = activeTurn;
    runtime.active.client.request('naiwa/stop-turn', { sessionId: session.id, turn }, 5000).catch(error => {
      if (finished || activeTurn !== turn || sentFor !== turn) return;
      sentFor = undefined;
      stopRequested = ui.stopping = false;
      ui.note('停止请求失败 · ' + plain(error.message), 'error');
    });
  }
  ui?.startTurn(prompt, () => { stopRequested = true; preparation.abort(); sendStop(); });
  const onNotification = notice => {
    if (notice.method === 'session.event' && notice.params.sessionId === session.id) {
      const { type, data } = notice.params.event;
      if (type === 'working-directory/change') runtime.recordDirectory(data.cwd);
      if (type === 'turn/start') { sawTurn = true; activeTurn = data.turn; sendStop(); }
      if (type === 'turn/end') activeTurn = undefined;
    }
    display(notice);
  };
  async function capture(directory) {
    try { return { baseline: await beginReview(directory, runtime.storageRoot, signal) }; }
    catch (error) { return { review: { problem: plain(error.message) } }; }
  }
  let baseline, review, result, stopped = false, diagnostic, initialScan;
  try {
    const initialDirectory = runtime.cwd;
    // Fresh sessions have a known origin. Overlap its read-only snapshot with the SDK handshake.
    if (runtime.durable === false && !signal.aborted) initialScan = capture(initialDirectory);
    const directory = await runtime.readDirectory(signal);
    if (!stopRequested && !runtime.closed) {
      ({ baseline, review } = await (initialScan && directory === initialDirectory ? initialScan : capture(directory)));
    }
    if (runtime.closed) return false;
    if (stopRequested) stopped = true;
    else {
      if (ui) { ui.phase = 'thinking'; ui.redraw(); }
      result = await session.run(prompt, { onNotification });
      const reason = result.events.findLast(event => event.type === 'turn/end')?.data.reason;
      stopped = reason?.kind === 'aborted' && reason.reason?.kind === 'user';
      if (!stopped && result.finishReason !== 'completed') {
        diagnostic = '本轮结束状态 ' + plain(result.finishReason ?? 'unknown');
        if (reason?.error?.message) diagnostic += '\n' + plain(reason.error.message);
      }
    }
  } catch (error) {
    if (error === preparation.signal.reason && preparation.signal.aborted) stopped = true;
    else diagnostic = plain(error.message);
  } finally {
    preparation.abort();
    if (initialScan) await initialScan;
  }
  finished = true;
  if (runtime.closed) return false;
  if (ui) { ui.stopCurrent = null; ui.stopping = false; ui.phase = 'reviewing'; ui.redraw(); }
  // State-only Harness commands have no native turn and preserve the last review.
  if (sawTurn) {
    if (baseline) {
      try { review = await finishReview(baseline); }
      catch (error) { review = { problem: plain(error.message) }; }
    }
    runtime.lastReview = { session: session.id, review };
    if (!ui?.closed) {
      try { await saveReview(runtime.home, session.id, review); }
      catch (error) {
        const warning = '无法保存本轮文件差异 · ' + plain(error.message);
        if (ui) ui.note(warning);
        else process.stderr.write(warning + '\n');
      }
    }
  }
  if (ui) ui.finish(result?.finalResponse, diagnostic, stopped);
  else {
    if (result?.finalResponse) process.stdout.write(plain(result.finalResponse) + '\n');
    if (diagnostic) process.stderr.write(diagnostic + '\n');
  }
  const completedTask = sawTurn && result?.finishReason === 'completed' && !diagnostic && !stopped;
  if (completedTask && !runtime.closed && !ui?.closed) sound?.enqueue();
  return !diagnostic;
}

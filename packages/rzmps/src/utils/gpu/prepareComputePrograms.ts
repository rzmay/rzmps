import type Benchmarks from '../../core/Benchmarks';
import type { ComputeNode } from 'three/webgpu';

type YieldingScheduler = { yield?: () => Promise<void> };

/**
 * Yields to the event loop. `scheduler.yield()` resumes without the 4 ms clamp that browsers apply to
 * nested zero-delay timers, so long preparation loops do not accumulate idle time between steps.
 */
function yieldToEventLoop(): Promise<void> {
  const scheduler = (globalThis as { scheduler?: YieldingScheduler }).scheduler;
  if (scheduler?.yield) return scheduler.yield();
  return new Promise(resolve => setTimeout(resolve, 0));
}

/**
 * Returns a function that yields only after `budgetMs` of continuous work since its last yield. Loops that
 * call it per item keep the page responsive without paying a yield for every cheap item.
 */
function createBudgetedYield(budgetMs = 8): () => Promise<void> | undefined {
  let sliceStart = performance.now();
  return () => {
    if (performance.now() - sliceStart < budgetMs) return undefined;
    return yieldToEventLoop().then(() => {
      sliceStart = performance.now();
    });
  };
}

/** Yield between graph builds and keep a bounded number of asynchronous compilations in flight.
 * Serial driver round-trips can leave the old, expensive tier running for seconds during live growth. */
export default async function prepareComputePrograms(renderer: { backend?: unknown },
  nodes: readonly ComputeNode[], current = () => true, benchmarks?: Benchmarks): Promise<void> {
  const compiler = renderer as {
    compileComputeAsync?: (nodes: ComputeNode[]) => Promise<void>;
  };
  if (!compiler.compileComputeAsync) return;
  const pending = new Set<Promise<void>>();
  // Graph builds are synchronous; yield once per frame-sized slice rather than before every node.
  const yieldIfDue = createBudgetedYield();
  let failure: unknown, failed = false;
  for (const node of nodes) {
    await yieldIfDue();
    if (!current() || failed) break;
    const preparation = Promise.resolve().then(() => {
      const started = performance.now();
      const family = node.name || 'compute';
      benchmarks?.set(`preparation/active/${family}`, 1);
      const compilation = compiler.compileComputeAsync!([node]);
      if (benchmarks) {
        const cpu = performance.now() - started;
        // Three builds asynchronously after this call. Submission is not graph-build CPU time.
        benchmarks.set(`preparation/submissionMs/${family}`, cpu);
        benchmarks.set('preparationLastBuildAt', started);
        benchmarks.set('preparationActiveCompilers', pending.size);
      }
      return compilation.finally(() => {
        benchmarks?.set(`preparation/active/${family}`, 0);
        benchmarks?.set(`preparation/compileWallMs/${family}`, performance.now() - started);
      });
    }).catch(cause => {
      failed = true; failure = cause;
    });
    pending.add(preparation);
    void preparation.then(() => pending.delete(preparation));
    if (pending.size >= 4) await Promise.race(pending);
  }
  // Even cancellation must settle outstanding users before the caller can retire captured bindings.
  await Promise.all(pending);
  benchmarks?.set('preparationActiveCompilers', 0);
  if (failed) throw failure;
}

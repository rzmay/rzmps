# Preview capture diagnostics

Website deployment no longer captures media; see [independent R2 publishing](publishing.md).

Run from the repository root after `npm run build`. This is an internal capture diagnostic,
not the particle-runtime benchmark suite. It uses the same preset factories, scenes, capture
harness, browser launcher and `Benchmarks` collector as deployment.

```sh
# All stages, 60 measured frames per stage, with each preset's actual preview settings.
node scripts/preview/benchmark.mjs --example fire --example acid --example volumetricSmoke

# Original behavior versus the optimized PNG-file and streaming paths; run sequentially.
node scripts/preview/benchmark.mjs --example acid --modes G --reference --output /tmp/capture-before
node scripts/preview/benchmark.mjs --example acid --modes GH --output /tmp/capture-after

# Explicit SwiftShader proxy, or omit --software on Render (auto-detected).
node scripts/preview/benchmark.mjs --example acid --modes GH --software
```

`--frames` defaults to 60; `--seconds` instead requests that many output seconds. Override
`--backend`, `--width`, `--height`, `--warmup`, `--fps`, `--format`, `--scene`, `--seed`,
`--timeout-ms` and `--output` as needed. Defaults come from each preset's preview configuration;
all selected modes use identical simulation settings and camera. MP4 and WebM are supported;
standalone PNGs/contact sheets still use `npm run preview`.

| Mode | Work performed |
| --- | --- |
| A | Simulation submission only |
| B | Simulation and render submission |
| C | Simulation and explicitly completed rendering |
| D | Simulation, rendering and RGBA readback |
| E | D plus PNG encoding |
| F | E plus browser-to-Node PNG/base64 transfer, without disk writes |
| G | Existing PNG-file pipeline, including final video encoding and validation |
| H | Asynchronous lossless PNG blobs streamed directly into FFmpeg |

`--reference` restores the original per-render compilation, completion waits, forced cubemap
refreshes and light redraw behavior for comparison. The reference pipeline is diagnostic only;
production videos use H. PNG captures retain their original standalone path.

The ignored output directory contains videos/posters, per-mode metadata, and cumulative
`report.json`/`report.md`. JSON includes mean/p95 and actual simulation-step/scene-render counts,
submission and synchronization spans, readback/encoding/transfer, Node disk/encoder/mux/validation
spans, separate renderer initialization/assets/warmup spans, first-frame cost, browser flags, graphics adapter, viewport, codec support and sampled memory.
`completedPipelineMs` combines the measured frame loop with the remaining encoding/mux/validation
tail. It excludes initialization and simulation warmup; `totalWallMs` includes them. The first
capture also includes a batch-cached Vite build. Do not compare cold total times as steady throughput.

CPU submission is not GPU execution. A/B can queue GPU work; their final fence is reported separately.
C explicitly fences every frame; D–H include readback completion. Stage spans can overlap and must
not be summed. FFmpeg runs concurrently with H, so its final drain is only the unfinished tail.
Node RSS excludes Chrome, FFmpeg and GPU allocations; browser heap is an approximate GC-dependent
sample. Neither is whole-worker peak memory. Run measurements sequentially to avoid contention.

Runtime benchmarks use real RAF intervals and normally omit image export. Capture deliberately
advances fixed simulation timestamps, renders the preset's complete scene with configured shadows
and reflections, and exports every frame. Its offline launch disables frame-rate/VSync limits;
its remaining flags share `scripts/browser/launch.utils.mjs`. JSON includes the benchmark profile's
flags for comparison; Linux benchmark-specific Vulkan flags are not silently added to capture.

## Measured optimization pass, December 4, 2026

Chrome 154.0.8037.57 on macOS/Apple M4 Pro; 60 frames per mode, 1920×1080/60 FPS, CRF 18,
unchanged preset warmup and scene. These are single-run diagnostics, not Linux/Render guarantees.
All three representative workloads completed A–H. A separate software run confirmed the actual
SwiftShader renderer string; selecting software flags on macOS does not reproduce Render's CPU budget.

| Workload/backend | Original mean/p95 ms | Optimized streaming mean/p95 ms | Completed pipeline, 60 frames |
| --- | ---: | ---: | ---: |
| Fire / native WebGL | 33.24 / 43.80 | 21.38 / 27.80 | 3.18 → 1.73 s |
| Acid / native WebGL | 24.49 / 28.40 | 16.01 / 22.70 | 2.25 → 1.32 s |
| Smoke / native WebGPU | 22.80 / 32.00 | 21.40 / 32.90 | 1.81 → 1.53 s |
| Acid / SwiftShader | 186.25 / 160.90 | 128.98 / 314.80 | 12.02 → 8.11 s |

SwiftShader Acid improved from 5.37 to 7.75 capture frames/s: approximately 89 → 62 seconds
for 480 frames, excluding setup/finalization. Do not apply those absolute times to Render.
Its higher p95 remains a limitation: the lower mean does not establish smoother tail latency.
Periodic reflection work and first-frame setup remain important to inspect with the saved scopes.

The harness forced every live cubemap to refresh every video frame, even when its own FPS was lower.
It now passes actual elapsed simulation time, preserving the configured cadence. Acid averaged
26.98 → 11.98 scene renders/frame. No cubemap resolution, shadow setting, preset quality, output
resolution, FPS or duration was reduced. Per-render WebGPU compilation and redundant explicit
completion waits were removed; required readback still completes rendering. A light redraw is retained
when its asynchronous readback is pending. A dedicated preview HTML entry omits the GUI and benchmark
catalog from the batch's one Vite build.

For native Acid, PNG-file capture after the scheduling fixes took 21.30 ms/frame; binary PNG streaming
then reduced it to 16.01 ms. Typical optimized native readback/PNG spans were 10–16 ms, transfer
1–2 ms, simulation 0.8–2.4 ms and render submission 0.4–0.9 ms. These are wall spans, not additive
GPU-stage attribution. SwiftShader's completed readback/PNG span remained about 121 ms: software
rendering/reflection completion is still dominant there.

Raw RGBA HTTP streaming was prototyped and rejected: 1080p frames caused large transfer/DevTools
round-trip delays (roughly 600 ms/frame in exploratory runs), despite modest Node receive times.
That input path is not retained. WebCodecs was also prototyped with explicit timestamps, immediate
frame release, software-requested encoding and a maximum three-frame queue. Chrome encoded 16
synthetic 1080p frames with H.264 and VP9, but neither a bitrate nor a per-frame quantizer establishes
equivalence to x264 CRF 18/slow. WebGPU also renders to an explicit texture, not the canvas accepted
by `VideoFrame`. WebCodecs was therefore not promoted; codec support is queried on the actual
browser during diagnostics. The selected path preserves the exact FFmpeg encoders and settings.

Both containers passed exact decoded-pixel, timestamp, frame-count, audio and poster comparisons
against the PNG-file encoder using deterministic synthetic frames. Representative videos were fully
decoded and posters inspected. Existing WebGL/WebGPU preview, source/event/light, audio and readback
acceptance tests passed. Sampled Node RSS was roughly 756–1237 MiB across cold builds; smoke JS heap
varied substantially with GC (roughly 340–590 MiB). A final 60-frame verification after reusing the packed
readback buffer measured 21.08 ms/frame, p95 35.5 ms, and approximately 182 MiB of sampled JS heap.
These figures are not a sustained-memory claim or a proven GC-independent memory reduction.
Streaming has one acknowledged frame in flight, bounded stdin backpressure, and a reused WebGPU
scratch canvas/packed buffer. Render validation is still required. No deployment flow, storage,
triggers, preset settings or capture deadlines were changed.

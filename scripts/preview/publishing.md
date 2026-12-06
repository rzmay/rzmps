# Independent preview publishing

Render builds the demo and documentation without Chromium, FFmpeg or required preview files.
GitHub Actions captures changed presets independently and publishes them to Cloudflare R2.
The website resolves each preset's latest successful manifest at runtime; publishing media does
not require another site build. Missing configuration or media produces a placeholder, not a
failed website deployment. Existing local capture and benchmark commands remain available.

## Configure R2 and GitHub

1. Create a dedicated **Standard** R2 bucket. Enable public reading through an R2 custom domain.
   Use the bucket-scoped **Object Read & Write** API token and store its access-key credentials
   in GitHub Secrets. No credential is exposed in the browser or passed to the capture step.
2. Configure these repository settings:

   | Kind              | Name                     | Purpose                                                        |
   | ----------------- | ------------------------ | -------------------------------------------------------------- |
   | Secret            | `R2_ACCESS_KEY_ID`       | Bucket-scoped S3 access key                                    |
   | Secret            | `R2_SECRET_ACCESS_KEY`   | Matching secret key                                            |
   | Variable          | `R2_ACCOUNT_ID`          | Cloudflare account ID                                          |
   | Variable          | `R2_BUCKET_NAME`         | Preview bucket name                                            |
   | Variable          | `PREVIEW_MEDIA_BASE_URL` | Public bucket origin, for example `https://media.example.com/` |
   | Optional variable | `PREVIEW_MAX_PARALLEL`   | Concurrent capture runners; defaults to 10                     |
   | Optional variable | `R2_STORAGE_WARN_BYTES`  | Storage warning threshold; defaults to 8,000,000,000 bytes     |

3. Add a bucket CORS policy allowing `GET` and `HEAD` from the demo/docs origins. For local
   development, also allow `http://localhost:3000` and `http://localhost:3001`.

   ```json
   [
     {
       "AllowedOrigins": ["https://your-site.example", "http://localhost:3000", "http://localhost:3001"],
       "AllowedMethods": ["GET", "HEAD"],
       "AllowedHeaders": ["Range"],
       "ExposeHeaders": ["ETag", "Content-Length", "Content-Range"],
       "MaxAgeSeconds": 3600
     }
   ]
   ```

4. Let the manifest's `Cache-Control: public, max-age=60, must-revalidate` take effect. Do not
   override JSON manifests with long-lived CDN caching. Fingerprinted media use one-year immutable
   caching. Keep negative-cache TTLs short so a previously missing manifest can appear promptly.
5. In Render's build environment set the same `PREVIEW_MEDIA_BASE_URL`. Build from the repository
   root with `npm ci && npm run scripts deploy:site`, publishing `dist`. Apply/sync `render.yaml`
   if the existing service still has the old Chrome/media build command. Changing the base URL
   requires a site rebuild; ordinary media publication under that base does not.

The [R2 development URL](https://developers.cloudflare.com/r2/buckets/public-buckets/) is rate-limited
and intended for development. Prefer a custom domain for production. See Cloudflare's
[CORS setup](https://developers.cloudflare.com/r2/buckets/cors/) and
[S3 token instructions](https://developers.cloudflare.com/r2/api/tokens/).

## Generate and retry

The **Publish previews** workflow runs after relevant changes reach `release`, daily at 04:23 UTC,
and through manual dispatch. It checks out a recorded `release` revision; arbitrary branches and
pull requests cannot use publishing credentials. The workflow file must also exist on the repository's
default branch for scheduled events to run.

Use **Actions → Publish previews → Run workflow**, selecting `release`. Leave `presets` empty to
reconcile the collection, or enter comma-separated IDs such as `acid,volumetricSmoke`. Enable
`force` to regenerate otherwise-current selected presets. A failed preset can be retried alone;
the next scheduled run also detects its stale or missing manifest. Unrelated documentation edits
do not trigger captures. Planning compares source/tool fingerprints, not the deployed website's age.

The planner reads public per-preset manifests and dynamically selects missing/stale previews. If
configuration is absent, its summary says unconfigured and no captures start. Bucket access is
checked before preparation. One job builds packages and the dedicated capture site once; a temporary
one-day artifact distributes those outputs to isolated matrix workers. Dependency/browser caches
and this build artifact are accelerators, never authoritative media storage. Each worker captures,
validates and publishes one preset immediately. Matrix failures do not cancel unrelated presets.

The planner lists skipped/planned IDs, and each worker summary lists generated/validated/published
or failed status, duration and failure reason. Failed captures preserve diagnostics for seven days.
Publishing failures do not remove the previously successful media.

Planning records the backend and reason for every decision. GPU-only implementation, diagnostics and
browser changes invalidate WebGPU previews without invalidating WebGL media. Shared visual inputs,
preset settings and toolchain changes still invalidate the affected captures normally.

Older WebGL publications retain their original hashes and assets through a pinned compatibility check:
their current visual inputs must match revision `88dc4d98`, and their existing hash must exactly match
the old fingerprint algorithm at `562e2202` or `88dc4d98` with the current tool versions. The planning
job fetches these two revisions explicitly. Missing compatibility history is an actionable error, rather
than silently scheduling the entire WebGL collection again. This bridge does not rewrite remote manifests.

## Publication and retention

Each preset owns `previews/<id>/manifest.json`. It records version, preset ID, input fingerprint,
settings, generation commit/run identity, checksums, and the current and previous successful asset
sets. Assets live under `previews/<id>/<fingerprint>/` with generation/content-hashed filenames,
including the poster PNG, configured MP4/WebM, and capture metadata JSON.

Uploads are create-only, use transport MD5, and are checked by size/SHA-256 metadata before the
pointer changes. Manifest replacement uses R2's atomic `If-Match`/`If-None-Match` writes. Source-ref
checks reject obsolete captures, run/attempt ordering prevents older results from replacing newer
results, and per-preset Actions concurrency cancels superseded jobs. Forced runs never overwrite
assets referenced by cached manifests.

Maintenance retains the current and previous successful asset sets indefinitely and waits seven
days before deleting unreferenced assets, including failed-upload leftovers. New generations use
fresh keys so cleanup cannot delete a newly uploaded replacement that happens to have identical
content. Cleanup rechecks the manifest ETag before deletion. Scheduled maintenance runs even when
all previews are current, reports object/byte totals and warns at the configured storage threshold.
Do not configure a blanket age-based bucket lifecycle rule that can delete current media.

R2 Standard currently includes [10 GB-month, 1 million Class A and 10 million Class B operations](https://developers.cloudflare.com/r2/pricing/),
with free egress. Two successful versions for this repository's 28 presets should normally occupy
far less than that, but retention/grace traffic and public traffic still count. Monitor R2 billing
and Actions usage; this is not a spending cap. Standard public GitHub runners suit this public
repository; private repositories must account for their included runner minutes separately.

## Capture limits and local commands

Capture quality and deterministic simulation remain unchanged. Defaults now separate:

- Browser initialization: 120 seconds.
- No meaningful progress: 60 seconds.
- Absolute capture duration: 30 minutes locally and for WebGL Actions captures; 300 minutes for WebGPU
  Actions captures, which run on SwiftShader.
- Actions capture job: 45 minutes for WebGL and 345 minutes for WebGPU, including setup, encoding,
  validation and upload, under the hosted runner's 360-minute job limit.

Once 20% of the frames are complete, a capture whose projected duration exceeds its absolute limit stops
with `Preview capture budget insufficient ... not a stall`. The projection uses whole-capture throughput at
the last completed frame, so an in-flight frame or a single slow compile does not shorten a healthy capture.
Inactivity, insufficient budget and the absolute limit are reported distinctly. None is retried
automatically; only WebGPU device loss is retried in a fresh browser.

Only completed initialization stages, advancing warmup steps, or acknowledged completed frames
extend the idle limit. Shader/light/log messages do not. Heartbeats include phase, elapsed/idle time,
rolling frames per second and ETA. Browsers and encoders are closed on timeout. Encoding retains a
separate bounded drain, and S3 requests use bounded timeouts/retries.

Override `--init-timeout-ms`, `--progress-timeout-ms`, `--timeout-ms`, or the corresponding
`RZMPS_PREVIEW_INIT_TIMEOUT_MS`, `RZMPS_PREVIEW_PROGRESS_TIMEOUT_MS`, `RZMPS_PREVIEW_TIMEOUT_MS`
environment variables. Legacy `--timeout-ms` now denotes the absolute capture limit.

```sh
# Existing local capture and local collection generation do not require R2 credentials.
npm run preview -- --example acid --format mp4 --frames 60
npm run generate:previews --workspace @rzmps/docs -- --example acid --skip-build

# The independent phases used by Actions, after building packages.
node scripts/preview/publish.mjs plan --presets acid
node scripts/preview/publish.mjs capture --example acid --force
node scripts/preview/publish.mjs validate --example acid
node scripts/preview/publish.mjs publish --example acid
node scripts/preview/publish.mjs maintenance
```

Publication expects GitHub run identity and checks the current `release` ref; use workflow dispatch
for real publishing. Planning needs the public base; publishing/maintenance need the R2 variables
and secrets. These commands never create buckets or change public-access/CORS configuration.

### Publishing from a Mac

Actions remains the primary publisher. A Mac with a native GPU can publish presets that Actions could
not finish (for example, WebGPU captures over the SwiftShader budget) to the same R2 manifests:

```sh
npm run scripts preview:publish                          # every preset that needs a publication
npm run scripts preview:publish -- --presets heatLaser   # selected presets
npm run scripts preview:publish -- --presets heatLaser --force
```

The command reads R2 settings from the repository-root `.env` (ignored by git): `R2_ACCOUNT_ID`,
`R2_BUCKET_NAME`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `PREVIEW_MEDIA_BASE_URL` and
`GITHUB_REPOSITORY`. It requires a clean checkout whose `HEAD` is the current `release` commit. It
builds packages once, then captures, validates and publishes each planned preset, printing a summary.

Local and Actions encoders differ, so their input hashes differ. Each accepts the other's publication
when the visual sources at the publishing commit match the current sources, so neither replaces the
other's unchanged previews. Local publications are marked `generation.local`; ordinary manifest
ordering still applies, and a later Actions publication for changed sources replaces them.

For another capture host, `node scripts/preview/build.mjs --output <directory>` builds reusable
capture assets, then `RZMPS_PREVIEW_SITE=<directory>` skips rebuilding them. The retained
[A–H diagnostic](README.md) remains independent of publishing and deployment.

## Troubleshooting

- **No previews:** check the public base in both GitHub Variables and Render, CORS, public access,
  and the per-preset manifest URL. The visible player/link retries periodically, retaining the last
  valid publication during outages. A changed base needs rebuilding; changed media do not.
- **Plan says unconfigured:** check the three R2 variables, public URL and both secrets. Capture
  is intentionally skipped until publication is configured.
- **Fingerprint mismatch:** workers must use the planned revision and identical FFmpeg/Chrome
  versions. Do not mix artifacts from different workflow runs.
- **Superseded:** a newer run or release commit won. Its publication remains authoritative; retry
  only from the current release branch.
- **No-progress timeout:** inspect the saved last meaningful phase and frame count. Increase the
  idle budget only for known legitimately slow single stages; logging is not proof of progress.
- **Upload failure:** inspect bucket-scoped write/list/read/delete permissions. Partial uploads
  remain unreferenced and expire after the grace period; the old manifest stays usable.

Cloud resources and credentials are not provisioned by this change. Validate a real one-preset
publication and runtime refresh after configuring R2 before expanding the first production batch.

## WebGPU failure isolation

GPU workers first check minimal compute/readback and scene rendering, then the standard 10k GPU
benchmark workload and a lightweight GPU particle fixture through the preview harness. These checks
use the same pinned Chrome and preview launch profile as the real capture. Backend verification is
explicit: a WebGL fallback fails the check. Production preset quality, duration and frame spacing
remain controlled by preset metadata.

Cold GPU preparation (initial scene shaders and the first completed simulation update) uses a
120-second inactivity budget. Unique successful shader, pipeline and graph completions, advancing queue
completions and completed warmup steps renew inactivity. Duplicate completion events, submissions,
browser heartbeats and console messages do not. The absolute cap never moves.
Once ready, the ordinary 60-second progress watchdog applies; encoding has its own bounded deadline.
GPU warmup renders the first populated simulation step once, while still in preparation. An empty
initial scene does not exercise the visible volume, particle materials or deferred driver graphics work.
The remaining warmup steps retain their configured simulation timing and yield after each completed
update so asynchronous preparation/readback can settle and
software adapters do not accumulate thirty updates before the first completion check. Shader creation,
submission and console messages never count as completed warmup.

`diagnostics.json` preserves actual adapter/device limits and features, submission/dispatch counts,
the latest queue wait/completion, pending graph/pipeline/error-scope operations, and CPU simulation-update duration.
`pendingOperations` also identifies buffer mapping, canvas PNG encoding, HTTP frame upload and encoder
backpressure. `firstFrameOperations` retains completed frame-zero timings after the rolling trace fills.
Synchronous pipeline creation is labeled `api-return`: it does not establish that the queued draw has
finished. Shader validation succeeding likewise does not mean pixels are ready. A pending
`GPUBuffer.mapAsync` for the frame-size buffer can represent earlier graphics work still executing.
Graph build stages distinguish synchronous JavaScript generation from GPU pipeline compilation. Shader sources and Chromium
stderr remain in the failure artifact. GPU workers also enable `RZMPS_PREVIEW_GPU_TRACE=true`, which
adds completion checkpoints for the first 128 submissions. Frame zero also records checkpoints for its
actual submissions, so completed lighting/depth work counts even after a long simulation warmup.
Its bounded pending-submission list helps
distinguish an unfinished shader/dispatch from rendering or image export. Local captures can enable
the same diagnostic without changing simulation or media settings:

```sh
RZMPS_PREVIEW_GPU_TRACE=true node scripts/preview/publish.mjs capture --example flipFluid --force

# Focused checks, with packages built and Chrome/FFmpeg installed.
node --test tests/preview/readback.browser.test.mjs tests/preview/gpu-reliability.browser.test.mjs
RZMPS_GPU_CAPTURE_EXTENDED=true node --test tests/preview/gpu-reliability.browser.test.mjs
```

Offline capture settles particle-light readback before submitting scene graphics. Waiting for light
data after an expensive draw can otherwise cause a second complete scene render of the same frame.
The delayed grouped-light fixture verifies three captured frames require three capture render
submissions, rather than six. PNG video frames stream to FFmpeg; production capture does not use
WebCodecs or wait for encoded output from each individual input frame.

The Linux runner uses the same asynchronous PNG-blob/HTTP browser export path for videos. Its
receiver retains PNGs for host-side FFmpeg finalization; the production worker streams them directly
to FFmpeg. The existing stream tests separately verify ordering, bounded input backpressure and
finalized video equivalence.

The extended checks include FLIP, volumetric smoke and volumetric fire. They reduce only the diagnostic
image dimensions and clip length; preset simulation quality remains unchanged. For finer separation,
the existing A–H capture diagnostic separates simulation-only frames, rendering, queue completion and
image export. Diagnostic captures are never substituted for published previews.

A successful native GPU capture does not establish hosted SwiftShader throughput. Compare adapter,
Chrome version, completed dispatches and queue timing before attributing a software-runner timeout
to simulation correctness; an emulated Linux/x64 container is also not a native Actions timing baseline.

## Software WebGPU throughput

GPU execution dominates software WebGPU captures. CPU-side simulation submission and render submission
take about 11 ms per Volumetric Smoke frame; nearly all remaining frame time is spent waiting for the
frame's readback, which completes only after the queued simulation and rendering have executed.
The library's own small readbacks (allocation, grid and event counters) are asynchronous and do not
block frame submission. Their `GPUBuffer.mapAsync` durations measure queued GPU work ahead of them, so
pending readbacks in a slow capture are a symptom of GPU load, not a separate synchronization cost.

Volumetric 1080p raymarching is the principal cost. On SwiftShader, 300 production frames of Volumetric
Smoke took about 72 seconds simulation-only (capture mode A, fenced) and 402 seconds with rendering and
export. At a quarter of the pixels, the same frames took 166 seconds, which places about 90% of rendering
cost in per-pixel ray marching. Frame cost grows as the plume fills the volume. The raymarch already skips
empty space, skips lighting for transparent strata and terminates on opacity; previews retain the preset's
step count, sample spacing, procedural density noise and resolution.

`VolumeRenderer.dynamicResolution` adapts interactive rendering to a real-time GPU budget. An offline capture
has no such budget, so the harness disables it for WebGPU captures and records each frame's
`volumeResolutionScales` in the capture metadata. Previously a slow software adapter lowered the volume's
resolution while a fast native GPU did not, and adaptation added timestamp queries and a reduced-resolution
pipeline compiled mid-capture. In one 300-frame native SwiftShader comparison, fixed full resolution reduced
frame time from 458 to 402 seconds.

Render-stage `GasModule`s previously disabled empty-space skipping for the whole volume. Volumetric Fire's
noise-contrast module therefore marched every ray step through empty space. Render modules now run only for
samples containing gas, and skipping remains active: the first 90 SwiftShader frames of Volumetric Fire took
116 seconds rather than 254. Fire's simulation is not bitwise repeatable between runs, so whole-video
comparisons differ by about 31 dB PSNR even between two identical runs. The occupancy browser test instead
verifies that skipping with a render module is pixel-identical to full marching.

Software rendering inverts the usual cost balance. With a native Metal adapter, the same 300 Volumetric Smoke
frames took about 3.8 ms of simulation and 5.8 ms of fenced 1080p rendering per frame. On SwiftShader they
took about 240 ms and 1.1 s. The simulation is roughly a hundred small dependent dispatches per step over a
sparse grid, so a hardware GPU spends much of that time on launch and barrier latency that costs little on a
CPU. Ray marching evaluates millions of pixels with 3D texture filtering and procedural noise, which hardware
texture units and thousands of GPU lanes absorb but SwiftShader executes as CPU instructions on a few cores.
Interactive rendering also usually uses a smaller canvas and adaptive volume resolution; previews use 1080p.

These measurements are from Chrome 154 SwiftShader on a 14-core Apple M4 Pro, single runs each. Hosted
four-vCPU runners were roughly 4–9 times slower per frame for Volumetric Smoke and about 17 times slower
over Volumetric Fire's first frames, so the remaining WebGPU limit reflects software-rendering throughput
rather than avoidable orchestration.

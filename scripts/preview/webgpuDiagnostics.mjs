/** Runs before page scripts, so initialization failures are observed as well as rendering failures. */
export function installWebGPUDiagnostics({ trace = false } = {}) {
  const report = (phase, details = {}) => {
    void globalThis.rzmpsPreviewReport?.({ phase, ...details });
  };
  let operationId = 0,
    canvasInstrumented = false,
    deviceActive = false;
  const fetch = globalThis.fetch?.bind(globalThis);
  if (fetch)
    globalThis.fetch = (...args) => {
      if (!deviceActive || typeof args[0] !== 'string' || !/^\/__rzmps_(capture_|frames)/.test(args[0]))
        return fetch(...args);
      return globalThis
        .rzmpsPreviewOperation('frame.fetch', () => fetch(...args))
        .then(response => {
          const text = response.text.bind(response);
          response.text = () => globalThis.rzmpsPreviewOperation('frame.response', text);
          return response;
        });
    };
  const begin = (operation, details = {}) => {
    const id = ++operationId;
    const context = { frame: globalThis.rzmpsPreviewFrame, ...details };
    report('operation-start', { operationId: id, operation, ...context });
    return { operationId: id, operation, ...context, started: performance.now() };
  };
  const end = (state, error) => {
    const { started, ...details } = state;
    report(error ? 'operation-failed' : 'operation-ready', {
      ...details,
      durationMs: performance.now() - started,
      message: error?.message,
    });
  };
  globalThis.rzmpsPreviewOperation = async (operation, run, details) => {
    const state = begin(operation, details);
    try {
      const result = await run();
      end(state);
      return result;
    } catch (error) {
      end(state, error);
      throw error;
    }
  };
  const limits = object =>
    Object.fromEntries(
      Object.getOwnPropertyNames(Object.getPrototypeOf(object))
        .filter(key => typeof object[key] === 'number')
        .map(key => [key, object[key]]),
    );
  if (!navigator.gpu) {
    report('gpu-unavailable');
    return;
  }
  if (typeof document !== 'undefined')
    setInterval(() => report('browser-heartbeat', { visibility: document.visibilityState }), 10000);
  const requestAdapter = navigator.gpu.requestAdapter.bind(navigator.gpu);
  navigator.gpu.requestAdapter = async options => {
    report('adapter-request', { options });
    const adapter = await requestAdapter(options);
    if (!adapter) {
      report('adapter-unavailable', { options });
      return null;
    }
    const info = adapter.info;
    report('adapter-ready', {
      options,
      info: info && {
        vendor: info.vendor,
        architecture: info.architecture,
        device: info.device,
        description: info.description,
        isFallbackAdapter: info.isFallbackAdapter,
      },
      features: [...adapter.features].sort(),
      limits: limits(adapter.limits),
    });
    const requestDevice = adapter.requestDevice.bind(adapter);
    adapter.requestDevice = async descriptor => {
      report('device-request', { descriptor });
      let device;
      try {
        device = await requestDevice(descriptor);
      } catch (error) {
        report('device-request-failed', { message: error.message });
        throw error;
      }
      report('device-ready', { features: [...device.features].sort(), limits: limits(device.limits) });
      deviceActive = true;
      device.lost.then(info => report('device-lost', { reason: info.reason, message: info.message }));
      device.addEventListener('uncapturederror', event => {
        report('gpu-error', { name: event.error.name, message: event.error.message });
      });
      let scopeId = 0;
      const scopes = [];
      const pushScope = device.pushErrorScope?.bind(device),
        popScope = device.popErrorScope?.bind(device);
      if (pushScope && popScope) {
        device.pushErrorScope = filter => {
          scopes.push(++scopeId);
          return pushScope(filter);
        };
        device.popErrorScope = async () => {
          const id = scopes.pop(),
            started = performance.now();
          report('scope-wait', { scopeId: id });
          const error = await popScope();
          report('scope-complete', { scopeId: id, durationMs: performance.now() - started, error: error?.message });
          return error;
        };
      }
      const programs = new WeakMap(),
        pipelines = new WeakMap(),
        renderPrograms = new WeakMap();
      let lastRender;
      if (device.createBuffer) {
        const createBuffer = device.createBuffer.bind(device);
        device.createBuffer = descriptor => {
          const buffer = createBuffer(descriptor);
          const map = buffer.mapAsync.bind(buffer);
          buffer.mapAsync = (...args) =>
            globalThis.rzmpsPreviewOperation('GPUBuffer.mapAsync', () => map(...args), {
              label: buffer.label,
              size: buffer.size,
              usage: buffer.usage,
              lastRender,
            });
          return buffer;
        };
      }
      let shaderIndex = 0,
        pipelineIndex = 0;
      // Observe existing submissions/fences without adding synchronization or changing dispatch sizes.
      let submissions = 0,
        dispatches = 0,
        lastDispatch;
      if (device.queue) {
        const submit = device.queue.submit.bind(device.queue);
        device.queue.submit = buffers => {
          submissions++;
          const firstFrame = globalThis.rzmpsPreviewFrame === 0;
          if ((trace && submissions <= 128) || submissions <= 16 || submissions % 100 === 0 || firstFrame)
            report('queue-submit', { submissions, dispatches, lastDispatch, frame: globalThis.rzmpsPreviewFrame });
          const result = submit(buffers);
          if ((trace && submissions <= 128) || firstFrame) {
            const count = submissions;
            void complete().then(
              () => report('queue-checkpoint', { submissions: count }),
              error => report('queue-failed', { submissions: count, message: error.message }),
            );
          }
          return result;
        };
        const complete = device.queue.onSubmittedWorkDone.bind(device.queue);
        device.queue.onSubmittedWorkDone = async () => {
          const started = performance.now();
          const pending = { submissions, dispatches };
          report('queue-wait', pending);
          await complete();
          report('queue-complete', { ...pending, durationMs: performance.now() - started });
        };
      }
      if (device.createCommandEncoder) {
        const createEncoder = device.createCommandEncoder.bind(device);
        device.createCommandEncoder = descriptor => {
          const encoder = createEncoder(descriptor);
          if (encoder.beginRenderPass) {
            const beginRender = encoder.beginRenderPass.bind(encoder);
            encoder.beginRenderPass = descriptor => {
              const pass = beginRender(descriptor);
              const setPipeline = pass.setPipeline.bind(pass);
              pass.setPipeline = pipeline => {
                lastRender = { pipeline: pipeline.label, ...renderPrograms.get(pipeline) };
                return setPipeline(pipeline);
              };
              return pass;
            };
          }
          const begin = encoder.beginComputePass.bind(encoder);
          encoder.beginComputePass = descriptor => {
            const pass = begin(descriptor);
            let pipeline, shader;
            const setPipeline = pass.setPipeline.bind(pass);
            pass.setPipeline = value => {
              pipeline = value.label;
              shader = pipelines.get(value);
              return setPipeline(value);
            };
            for (const method of ['dispatchWorkgroups', 'dispatchWorkgroupsIndirect']) {
              const dispatch = pass[method].bind(pass);
              pass[method] = (...args) => {
                dispatches++;
                const dimensions = method === 'dispatchWorkgroups' ? args : undefined;
                lastDispatch = { pipeline, shader, method, dimensions };
                if ((trace && dispatches <= 128) || dispatches <= 32 || dispatches % 100 === 0)
                  report('compute-dispatch', {
                    dispatches,
                    pipeline,
                    shader,
                    method,
                    dimensions: method === 'dispatchWorkgroups' ? args : undefined,
                    offset: method === 'dispatchWorkgroupsIndirect' ? args[1] : undefined,
                  });
                return dispatch(...args);
              };
            }
            return pass;
          };
          return encoder;
        };
      }
      const createShader = device.createShaderModule.bind(device);
      device.createShaderModule = descriptor => {
        const started = performance.now();
        const module = createShader(descriptor);
        const shader = ++shaderIndex;
        programs.set(module, shader);
        report('shader-module', { shader, label: descriptor.label, code: descriptor.code });
        void module
          .getCompilationInfo()
          .then(info => {
            if (!info.messages.some(message => message.type === 'error'))
              report('shader-ready', { shader, label: descriptor.label, durationMs: performance.now() - started });
            for (const message of info.messages) {
              if (message.type === 'error')
                report('shader-error', {
                  label: descriptor.label,
                  message: message.message,
                  line: message.lineNum,
                  column: message.linePos,
                });
            }
          })
          .catch(error => report('shader-info-failed', { message: error.message }));
        return module;
      };
      for (const name of [
        'createRenderPipeline',
        'createRenderPipelineAsync',
        'createComputePipeline',
        'createComputePipelineAsync',
      ]) {
        const original = device[name].bind(device);
        device[name] = descriptor => {
          const label = descriptor.label;
          const shader = programs.get(descriptor.compute?.module);
          const graphics = {
            vertex: programs.get(descriptor.vertex?.module),
            fragment: programs.get(descriptor.fragment?.module),
          };
          const pipelineId = ++pipelineIndex;
          report('pipeline-start', { pipelineId, shader, ...graphics, method: name, label });
          const started = performance.now();
          let result;
          try {
            result = original(descriptor);
          } catch (error) {
            report('pipeline-failed', { pipelineId, shader, method: name, label, message: error.message });
            throw error;
          }
          if (result?.then)
            return result.then(
              pipeline => {
                if (shader !== undefined) pipelines.set(pipeline, shader);
                else renderPrograms.set(pipeline, graphics);
                report('pipeline-ready', {
                  pipelineId,
                  shader,
                  method: name,
                  label,
                  durationMs: performance.now() - started,
                  completion: 'compiled',
                });
                return pipeline;
              },
              error => {
                report('pipeline-failed', { pipelineId, shader, method: name, message: error.message });
                throw error;
              },
            );
          if (shader !== undefined) pipelines.set(result, shader);
          else renderPrograms.set(result, graphics);
          report('pipeline-ready', {
            pipelineId,
            shader,
            method: name,
            label,
            durationMs: performance.now() - started,
            completion: 'api-return',
          });
          return result;
        };
      }
      const canvasPrototype = globalThis.HTMLCanvasElement?.prototype;
      if (canvasPrototype && !canvasInstrumented) {
        const toBlob = canvasPrototype.toBlob;
        canvasInstrumented = true;
        canvasPrototype.toBlob = function (callback, ...args) {
          const state = begin('canvas.toBlob', { width: this.width, height: this.height });
          try {
            return toBlob.call(
              this,
              blob => {
                end(state, blob ? undefined : new Error('Canvas returned an empty Blob'));
                callback(blob);
              },
              ...args,
            );
          } catch (error) {
            end(state, error);
            throw error;
          }
        };
      }
      return device;
    };
    return adapter;
  };
}

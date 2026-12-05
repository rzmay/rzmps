/** Runs before page scripts, so initialization failures are observed as well as rendering failures. */
export function installWebGPUDiagnostics({ trace = false } = {}) {
  const report = (phase, details = {}) => {
    void globalThis.rzmpsPreviewReport?.({ phase, ...details });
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
        pipelines = new WeakMap();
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
          if ((trace && submissions <= 128) || submissions <= 16 || submissions % 100 === 0)
            report('queue-submit', { submissions, dispatches, lastDispatch });
          const result = submit(buffers);
          if (trace && submissions <= 128) {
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
          report('queue-wait', { submissions, dispatches });
          await complete();
          report('queue-complete', { submissions, dispatches, durationMs: performance.now() - started });
        };
      }
      if (device.createCommandEncoder) {
        const createEncoder = device.createCommandEncoder.bind(device);
        device.createCommandEncoder = descriptor => {
          const encoder = createEncoder(descriptor);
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
          const pipelineId = ++pipelineIndex;
          report('pipeline-start', { pipelineId, shader, method: name, label });
          const started = performance.now();
          const result = original(descriptor);
          if (result?.then)
            return result.then(
              pipeline => {
                if (shader !== undefined) pipelines.set(pipeline, shader);
                report('pipeline-ready', {
                  pipelineId,
                  shader,
                  method: name,
                  label,
                  durationMs: performance.now() - started,
                });
                return pipeline;
              },
              error => {
                report('pipeline-failed', { pipelineId, shader, method: name, message: error.message });
                throw error;
              },
            );
          if (shader !== undefined) pipelines.set(result, shader);
          report('pipeline-ready', {
            pipelineId,
            shader,
            method: name,
            label,
            durationMs: performance.now() - started,
          });
          return result;
        };
      }
      return device;
    };
    return adapter;
  };
}

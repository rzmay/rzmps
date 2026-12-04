/** Three.js retains WebGPU's 256-byte row padding in texture readback buffers. */
export function packRGBA(pixels, width, height, destination) {
  const rowBytes = width * 4;
  const bytes = new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength);
  const stride = bytes.length === rowBytes * height ? rowBytes : Math.ceil(rowBytes / 256) * 256;
  if (bytes.length < (height - 1) * stride + rowBytes) throw new Error('Incomplete WebGPU texture readback');
  const packed = destination ?? new Uint8ClampedArray(rowBytes * height);
  if (packed.length !== rowBytes * height) throw new Error('Incorrect readback destination size');
  for (let row = 0; row < height; row++) {
    packed.set(bytes.subarray(row * stride, row * stride + rowBytes), row * rowBytes);
  }
  return packed;
}

/** Bypass headless canvas swap chains; capture the rendered texture explicitly. */
export async function readTargetPNG(renderer, target, width, height) {
  const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d').putImageData(new ImageData(packRGBA(pixels, width, height), width, height), 0, 0);
  return canvas.toDataURL('image/png');
}

/** Raw diagnostic readback: WebGL rows are bottom-up; WebGPU rows are top-down. */
export async function readFrameRGBA(renderer, target, width, height) {
  if (target) return packRGBA(await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height), width, height);
  const pixels = new Uint8Array(width * height * 4);
  const gl = renderer.getContext();
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  return pixels;
}

export function framePNG(pixels, width, height, flip = false) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const bytes = new Uint8ClampedArray(pixels.length);
  const stride = width * 4;
  for (let y = 0; y < height; y++) {
    const source = flip ? height - 1 - y : y;
    bytes.set(pixels.subarray(source * stride, (source + 1) * stride), y * stride);
  }
  canvas.getContext('2d').putImageData(new ImageData(bytes, width, height), 0, 0);
  return canvas.toDataURL('image/png');
}

const readbackCanvases = new WeakMap();

/** Lossless asynchronous PNG encoding; Blob uploads avoid base64 and JSON copies. */
export async function readFrameBlob(renderer, target, width, height) {
  let canvas = renderer.domElement;
  if (target) {
    let cached = readbackCanvases.get(renderer);
    if (!cached || cached.canvas.width !== width || cached.canvas.height !== height) {
      const scratch = document.createElement('canvas');
      scratch.width = width;
      scratch.height = height;
      cached = { canvas: scratch, pixels: new Uint8ClampedArray(width * height * 4) };
      readbackCanvases.set(renderer, cached);
    }
    const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height);
    packRGBA(pixels, width, height, cached.pixels);
    canvas = cached.canvas;
    canvas.getContext('2d').putImageData(new ImageData(cached.pixels, width, height), 0, 0);
  }
  return new Promise((resolve, reject) =>
    canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error('PNG encoding failed'))), 'image/png'),
  );
}

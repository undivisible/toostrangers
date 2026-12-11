export const MAX_IMAGE_BYTES = 512 * 1024;
export const IMAGE_CHUNK_BYTES = 16 * 1024 - 8;
export const MAX_IMAGE_SIDE = 1600;

export async function prepareImage(file) {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type))
    throw new Error("Choose a JPG, PNG or WebP image.");
  if (file.size > 10 * 1024 * 1024)
    throw new Error("Choose an image smaller than 10 MB.");
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("That image could not be opened.");
  }
  try {
    const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    // Rasterize before sending: original EXIF, GPS, filename and embedded metadata stay local.
    for (const quality of [0.85, 0.65, 0.45]) {
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
      if (blob && blob.size <= MAX_IMAGE_BYTES) return blob;
    }
    throw new Error("That image is too detailed. Choose a smaller image.");
  } finally {
    bitmap.close();
  }
}

// Reject oversized JPEG dimensions before a peer-controlled file reaches the image decoder.
export function validImage(bytes) {
  if (bytes.length < 12 || bytes.length > MAX_IMAGE_BYTES ||
      bytes[0] !== 0xff || bytes[1] !== 0xd8 ||
      bytes.at(-2) !== 0xff || bytes.at(-1) !== 0xd9) return false;
  let offset = 2, dimensionsChecked = false;
  while (offset + 3 < bytes.length) {
    if (bytes[offset++] !== 0xff) return false;
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (marker === 0xd9) return false;
    const length = (bytes[offset] << 8) | bytes[offset + 1];
    if (length < 2 || offset + length > bytes.length) return false;
    if (marker === 0xda) return dimensionsChecked;
    if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
      if (length < 8 || dimensionsChecked || marker !== 0xc0) return false;
      const height = (bytes[offset + 3] << 8) | bytes[offset + 4];
      const width = (bytes[offset + 5] << 8) | bytes[offset + 6];
      if (!width || !height || width > MAX_IMAGE_SIDE || height > MAX_IMAGE_SIDE) return false;
      dimensionsChecked = true;
    }
    offset += length;
  }
  return false;
}

export async function sendImage(channel, blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  for (let offset = 0; offset < bytes.length; offset += IMAGE_CHUNK_BYTES) {
    if (channel.readyState !== "open") throw new Error("Connection interrupted. Try again.");
    if (channel.bufferedAmount > 64 * 1024) {
      await new Promise((resolve, reject) => {
        const finish = (error) => {
          clearTimeout(timeout);
          channel.removeEventListener("bufferedamountlow", drained);
          channel.removeEventListener("close", closed);
          error ? reject(error) : resolve();
        };
        const drained = () => finish();
        const closed = () => finish(new Error("Connection interrupted. Try again."));
        const timeout = setTimeout(closed, 15_000);
        channel.bufferedAmountLowThreshold = 32 * 1024;
        channel.addEventListener("bufferedamountlow", drained, { once: true });
        channel.addEventListener("close", closed, { once: true });
      });
    }
    if (channel.readyState !== "open") throw new Error("Connection interrupted. Try again.");
    const part = bytes.subarray(offset, offset + IMAGE_CHUNK_BYTES);
    const frame = new Uint8Array(8 + part.length);
    const header = new DataView(frame.buffer);
    header.setUint32(0, bytes.length);
    header.setUint32(4, offset);
    frame.set(part, 8);
    channel.send(frame.buffer);
  }
}

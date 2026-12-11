import { mkdir, copyFile } from "node:fs/promises";
import { createHash } from "node:crypto";

// Pin model artifacts so an upstream update cannot silently change matching.
const revision = "751bff37182d3f1213fa05d7196b954e230abad9";
const files = [
  "config.json",
  "tokenizer.json",
  "tokenizer_config.json",
  "onnx/model_quantized.onnx",
];
for (const file of files) {
  const dest = `public/models/all-MiniLM-L6-v2/${file}`;
  await mkdir(dest.slice(0, dest.lastIndexOf("/")), { recursive: true });
  const response = await fetch(
    `https://huggingface.co/Xenova/all-MiniLM-L6-v2/resolve/${revision}/${file}`,
  );
  if (!response.ok)
    throw new Error(`Model download failed: ${file} (${response.status})`);
  const data = new Uint8Array(await response.arrayBuffer());
  if (data.length > 25 * 1024 * 1024)
    throw new Error(`${file} exceeds Pages asset limit`);
  await Bun.write(dest, data);
  console.log(
    `${file}: ${data.length} bytes sha256:${createHash("sha256").update(data).digest("hex")}`,
  );
}
await mkdir("public/wasm", { recursive: true });
for (const name of [
  "ort-wasm-simd-threaded.jsep.mjs",
  "ort-wasm-simd-threaded.jsep.wasm",
]) {
  await copyFile(
    `node_modules/onnxruntime-web/dist/${name}`,
    `public/wasm/${name}`,
  );
}

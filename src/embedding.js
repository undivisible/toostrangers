import { env, pipeline } from "@huggingface/transformers";

env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = `${self.location.origin}/models/`;
env.useBrowserCache = false;
env.useFSCache = false;
env.backends.onnx.wasm.wasmPaths = `${self.location.origin}/wasm/`;
env.backends.onnx.wasm.numThreads = 1;
let extractor;

self.onmessage = async ({ data }) => {
  try {
    extractor ??= pipeline("feature-extraction", "all-MiniLM-L6-v2", {
      dtype: "q8",
      device: "wasm",
      progress_callback: (event) => {
        if (event.status === "progress" && event.file?.endsWith(".onnx"))
          self.postMessage({ progress: event.progress });
      },
    });
    const model = await extractor;
    const output = await model(data, { pooling: "mean", normalize: true });
    self.postMessage({ vector: Array.from(output.data) });
  } catch {
    extractor = undefined;
    self.postMessage({ error: true });
  }
};

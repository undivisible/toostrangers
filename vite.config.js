import { defineConfig } from "vite";
import UnoCSS from "@unocss/vite";
import presetMini from "@unocss/preset-mini";

export default defineConfig({
  plugins: [UnoCSS({ presets: [presetMini()] })],
});

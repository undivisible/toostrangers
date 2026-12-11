import { defineConfig } from "vite";
import UnoCSS from "@unocss/vite";
import presetMini from "@unocss/preset-mini";

export default defineConfig({
  plugins: [UnoCSS({
    presets: [presetMini()],
    shortcuts: {
      symbol: 'inline-flex items-center justify-center w-[1em] h-[1em] shrink-0 overflow-hidden align-middle',
      primary: 'flex items-center justify-between w-full min-h-64px rounded-12px bg-[#e8e8e8] text-[#080808] text-16px font-500 tracking-[-0.2px] py-18px px-22px',
      quiet: 'inline-flex items-center gap-6px p-12px text-14px text-[#aaa]',
      fields: 'pt-23px',
      'gender-fields': 'grid grid-cols-2 gap-14px mt-24px',
      'country-fields': 'grid grid-cols-2 gap-14px mt-24px',
      'topic-tags': 'flex flex-wrap gap-7px mt-12px empty:hidden',
      'field-note': 'text-12px leading-[1.5] mt-10px mb-0 mx-0 text-[#aaa]',
      consent: 'text-11px text-[#888] mt-30px mb-0 mx-0',
      'room-top': 'flex items-center justify-between gap-10px border-b border-b-solid border-b-[#292929] pb-15px',
      'peer-info': 'pt-16px leading-[1.5]',
      'peer-profile': 'm-0 text-14px text-[#ddd]',
      'match-reason': 'mt-3px mb-0 mx-0 text-12px text-[#999] [overflow-wrap:anywhere]',
      composer: 'flex items-center gap-4px border border-solid border-[#303030] rounded-14px p-6px',
      'message-input': 'flex-1 border-0 m-0 bg-transparent py-12px px-8px text-15px',
      'icon-button': 'shrink-0 w-44px h-44px p-0 rounded-8px grid place-items-center',
      'send-button': 'bg-[#e8e8e8] text-[#111]',
    },
  })],
});

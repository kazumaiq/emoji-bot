import { initWasm, Resvg } from "@resvg/resvg-wasm";
import { decodePng } from "./png.ts";

let ready: Promise<void> | undefined;

export async function renderSvg(bytes: Uint8Array, wasm: WebAssembly.Module) {
  if (bytes.length > 1024 * 1024) throw Error("SVG больше 1 МБ");
  const xml = new TextDecoder().decode(bytes);
  if (/<!ENTITY|<(?:image|foreignObject|script|feImage|text)\b/i.test(xml)) {
    throw Error("Экспортируй SVG в кривых без вложенных картинок или отправь PNG");
  }
  await (ready ??= initWasm(wasm));
  const probe = new Resvg(xml);
  const mode = probe.width >= probe.height ? "width" : "height";
  probe.free();
  const svg = new Resvg(xml, { fitTo: { mode, value: 512 } });
  try {
    const rendered = svg.render();
    try {
      // PNG converts premultiplied alpha to the straight RGBA expected by the resampler.
      return await decodePng(rendered.asPng());
    } finally { rendered.free(); }
  } finally { svg.free(); }
}

/**
 * Brotli 解压:Web 平台没有这个能力,必须自带一份 wasm 解码器。
 *
 * **为什么需要它**:宿主转发通道(如 TauriTavern 的 `/proxy`)会把目标的响应头逐字复制给页面,
 * 而响应体在宿主侧没有被解压(reqwest 用 default-features = false,没编 gzip/brotli feature),
 * 于是页面拿到的是压缩字节 + `content-encoding: br`。WebView **不解码被拦截的响应**
 * (Chromium 只对真实网络响应做内容解码),`response.json()` 读到二进制就会失败。
 * 而 `DecompressionStream` 按规范只支持 gzip/deflate,没有 br —— 只能自带解码器。
 *
 * **惰性加载**:只有真遇到 br 压缩体才把 wasm 取进来(约 200 KB),正常直连路径一字节都不多花。
 * wasm 由 `vite.config.ts` 的 copy-brotli-wasm 以固定文件名产出到 dist,这里按模块 URL 推相对路径,
 * 与 index.css 同一纪律:部署在 ST 的哪个子目录下都成立。
 */

import initBrotli, { decompress as brotliDecompress } from 'brotli-dec-wasm/web';

let ready: Promise<unknown> | null = null;

async function ensureReady(): Promise<void> {
  // 只初始化一次;失败时把 promise 清掉,下一次请求可以重试(网络抖动不该永久废掉解码能力)
  ready ??= initBrotli({
    module_or_path: new URL('./brotli_dec_wasm_bg.wasm', import.meta.url),
  }).catch(error => {
    ready = null;
    throw error;
  });
  await ready;
}

/** 解一段 Brotli 数据。首次调用会先加载 wasm。 */
export async function decompressBrotli(bytes: Uint8Array): Promise<Uint8Array> {
  await ensureReady();
  return brotliDecompress(bytes);
}

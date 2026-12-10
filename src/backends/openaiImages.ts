/**
 * 「中转站」生图后端:OpenAI Images 兼容接口(POST /v1/images/generations)。
 *
 * 为什么单开一个后端而不是塞进 ComfyUI / NAI:协议不同。聚合站吃的是
 * `{model, prompt, n, size, response_format}` + `Authorization: Bearer <key>`,
 * 既不是 ComfyUI 的工作流 JSON,也不是 NAI 的 v4_prompt 结构。
 *
 * 本模块只做「一次出图、拿到图」,返回 ComfyImageResult 同形结果——
 * 落盘/侧写/图库/楼层卡片/公开接口全都复用既有链路,一行都不用改
 * (storage.ts 的 prepareImageForStorage 已支持 data URL)。
 *
 * 两个实测口径(asia.nexavlinks.com + gpt-image-2.6-flare,2026-12):
 * - `response_format: 'b64_json'` 可用 → 直接拿字节,不必二次下载;
 *   站方不支持时回落 `data[0].url`(那是第三方 CDN,浏览器端可能被 CORS 挡);
 * - `size` 接受任意 "WxH":实测请求 832×1216,下载回来就是 832×1216(未被对齐或裁切),
 *   故直接吃渠道页配的横竖尺寸,与 ComfyUI/NAI 同一套 size.ts 口径。
 *
 * 这个后端**不进并发闸门**:闸门(genQueue)是为 NAI 那种「服务端不排队、账号级限流」
 * 的阻塞式接口准备的,本后端没有这个概念,加了只会凭白多一层等待。
 */

import { decompressBrotli } from '@/backends/brotli';
import type { ComfyImageResult } from '@/backends/comfyui';
import { parseSize, pickSize, type Orientation, type SizePair } from '@/backends/size';

export interface OpenAIImageConn extends SizePair {
  url: string;
  key: string;
  model: string;
  /** 为 true 才带上 `nsfw: true`(pipi 智绘 Grok image-2 专用;非标准参数,默认不发)。 */
  nsfw?: boolean;
}

/** 与 NaiError / ComfyUIError 同款:带 status,便于上层按「配置错误 / 限流」分流。 */
export class OpenAIImageError extends Error {
  status: number;
  constructor(message: string, status = 0) {
    super(message);
    this.name = 'OpenAIImageError';
    this.status = status;
  }
}

/**
 * 拼端点:base 去尾斜杠;用户已经写到 `/v1` 或写全了整条端点时原样使用,
 * 免得「地址填成 …/v1」时拼出 …/v1/v1/images/generations。
 */
export function openAIEndpoint(url: string, path = 'images/generations'): string {
  const base = (url ?? '').trim().replace(/\/+$/, '');
  if (!base) throw new OpenAIImageError('请先填写中转站接口地址');
  const seg = path.replace(/^\/+/, '');
  if (base.endsWith(`/${seg}`)) return base;
  if (base.endsWith('/v1')) return `${base}/${seg}`;
  return `${base}/v1/${seg}`;
}

function requestHeaders(key: string): Record<string, string> {
  return { 'Content-Type': 'application/json', Authorization: `Bearer ${key.trim()}` };
}

async function httpError(response: Response, label: string): Promise<OpenAIImageError> {
  const text = (await response.text().catch(() => '')).trim();
  return new OpenAIImageError(
    `${label} (${response.status})${text ? `：${text.slice(0, 500)}` : ''}`,
    response.status,
  );
}

/** 只有「请求根本没送出去」才算网络级失败:HTTP 状态错误是后端的真实反馈,换通道结果一样。 */
function isNetworkError(error: unknown): boolean {
  if (error instanceof DOMException && error.name === 'AbortError') return false;
  return error instanceof TypeError;
}

/**
 * TS 5.7 起 TypedArray 带 ArrayBufferLike 泛型,而 Blob/Response 只接受普通 ArrayBuffer 背书的实例。
 * wasm 解码器返回的底层同样是普通 ArrayBuffer,故按事实收窄;真不是时才复制一份。
 */
function asBodyBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  return bytes.buffer instanceof ArrayBuffer ? (bytes as Uint8Array<ArrayBuffer>) : new Uint8Array(bytes);
}

/** Web 自带的那三种(规范里没有 br)。用 Blob.stream() 喂进去,避免整段再复制一次。 */
async function inflate(
  bytes: Uint8Array<ArrayBuffer>,
  format: 'gzip' | 'deflate' | 'deflate-raw',
): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream(format));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** 用新字节重建响应;`dropEncoding` = 已解压,必须删掉 content-encoding 与 content-length。 */
function rebuildResponse(
  source: Response,
  bytes: Uint8Array<ArrayBuffer>,
  dropEncoding: boolean,
): Response {
  const headers = new Headers(source.headers);
  if (dropEncoding) {
    headers.delete('content-encoding');
    headers.delete('content-length');
  }
  return new Response(bytes, { status: source.status, statusText: source.statusText, headers });
}

/**
 * 解掉**转发通道**上残留的压缩体。
 *
 * 只对转发通道用:直连时浏览器已经把真实网络响应解压好了(而 `content-encoding` 头仍留在
 * Response 上),照头再解一次会把可读正文解坏 —— 所以直连路径绝不调用本函数。
 *
 * 解码失败一律把已读到的原字节交还下游(不抛错):有的宿主可能已经解压却没删头,那时原字节
 * 本就是可读的;真解不开时,下游的 JSON 报错会带上 content-encoding,足以定位。
 */
async function decodeProxyBody(response: Response): Promise<Response> {
  const header = (response.headers.get('content-encoding') ?? '').trim().toLowerCase();
  if (!header || header === 'identity') return response;

  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = new Uint8Array(await response.arrayBuffer());
  } catch {
    return response;
  }

  // 多个编码按声明顺序叠加,解码要倒着来
  const encodings = header
    .split(',')
    .map(part => part.trim())
    .filter(Boolean)
    .reverse();
  try {
    let decoded: Uint8Array<ArrayBuffer> = bytes;
    for (const encoding of encodings) {
      if (encoding === 'br') decoded = asBodyBytes(await decompressBrotli(decoded));
      else if (encoding === 'gzip' || encoding === 'deflate' || encoding === 'deflate-raw') {
        decoded = await inflate(decoded, encoding);
      } else throw new OpenAIImageError(`转发响应用了不认识的压缩编码:${encoding}`);
    }
    return rebuildResponse(response, decoded, true);
  } catch (error) {
    console.warn('[柏宝绘] 转发响应解压失败,按原字节交给下游', error);
    return rebuildResponse(response, bytes, false);
  }
}

/**
 * 请求通道:浏览器直连优先,被跨域拦下时回退**宿主转发路由** `/proxy/<url>`。
 *
 * 这条腿是必需的,不是优化:中转站普遍不发 CORS 头(实测 asia.nexavlinks.com 的预检
 * 直接 403),浏览器里带 Authorization 的跨域请求必挂 —— 而单测跑在 Node 里没有跨域,
 * 只看单测是发现不了的。宿主转发由进程代发请求,不受同源策略约束:
 * - TauriTavern(Rust 后端):有 `/proxy/*` 兼容路由,首次访问某个来源会弹原生授权对话框
 *   (「允许连接到自定义端点?」→「信任并连接」);该路由在 2026.11.16 的 Canary 才加入;
 * - SillyTavern(Node 后端):`/proxy/:url(*)` 需要 config.yaml 里 `enableCorsProxy: true`
 *   (或 `--corsProxy`),否则该路由固定返回 404 + 「CORS proxy is disabled」。
 *
 * 与 ComfyUI 后端同一套纪律:直连成功就不走转发(无探测、无缓存过期问题)。
 */
/**
 * 判断这是不是**宿主的 SPA 兜底页**而不是目标响应。
 *
 * 未命中的路由会被 webview 的资产层接走,返回前端 index.html(状态码 200 + text/html,标题
 * 就是应用名)。实测:本机 TauriTavern 缺 /proxy 路由时,出图请求拿到的正是 831 KB 的前端
 * 页面 —— 它冒充成「响应」,只看状态码根本发现不了。
 */
async function isHostSpaFallback(response: Response): Promise<boolean> {
  const type = (response.headers.get('content-type') ?? '').toLowerCase();
  if (!type.includes('text/html')) return false;
  // 兜底页带应用标识;若只是目标自己回 HTML(如 Cloudflare 挑战页),不当成兜底
  const head = await response
    .clone()
    .text()
    .then(text => text.slice(0, 2048))
    .catch(() => '');
  return /<title>\s*(TauriTavern|SillyTavern)/i.test(head) || /<base href="\/">/i.test(head);
}

/** 取本机酒馆版本,只为了把「该更新到什么」写清楚。取不到返回空串。 */
async function hostVersion(): Promise<string> {
  try {
    const response = await fetch('/version');
    if (!response.ok) return '';
    const data = (await response.json()) as Record<string, unknown>;
    const pick = (key: string) => (typeof data[key] === 'string' ? (data[key] as string).trim() : '');
    const tauri = pick('tauriVersion');
    const pkg = pick('pkgVersion');
    if (tauri) return `TauriTavern ${tauri}${pkg ? `(内嵌前端 ${pkg})` : ''}`;
    if (pkg) return `SillyTavern ${pkg}`;
    return pick('agent');
  } catch {
    return '';
  }
}

/**
 * 请求通道:浏览器直连优先,被跨域拦下时回退**宿主转发路由** `/proxy/<url>`。
 *
 * 这条腿是必需的,不是优化:中转站普遍不发 CORS 头(实测预检直接 403),浏览器里带
 * Authorization 的跨域请求必挂 —— 而单测跑在 Node 里没有跨域,只看单测是发现不了的。
 * 宿主转发由进程代发请求,不受同源策略约束:
 * - TauriTavern(Rust 后端)有 `/proxy/*` 兼容路由,首次访问某个来源会弹原生授权对话框
 *   (「允许连接到自定义端点?」→「信任并连接」);该路由自 Canary 2026.11.16 起才有,
 *   更早的构建会让请求落到 webview 资产兜底、拿回前端页面;
 * - SillyTavern(Node 后端):`/proxy/:url(*)` 需要 config.yaml 里 `enableCorsProxy: true`
 *   (或 `--corsProxy`),否则该路由固定返回 404 + 「CORS proxy is disabled」。
 *
 * 与 ComfyUI 后端同一套纪律:直连成功就不走转发(无探测、无缓存过期问题)。
 */
async function proxyFetch(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (error) {
    if (!isNetworkError(error)) throw error;
  }

  // 宿主两种写法都认:TauriTavern 显式 decodeURIComponent,而 SillyTavern 的 Express
  // `:url(*)` 参数本身就会被解码。但某个构建可能只认一种,另一种会落到 SPA 兜底(200 + HTML),
  // 所以两种都试。首选百分号编码:路径里不出现 `//` 与 `?`,最不容易被中间层重写。
  const attempts = [`/proxy/${encodeURIComponent(url)}`, `/proxy/${url}`];
  let sawSpaFallback = false;

  for (const path of attempts) {
    let response: Response;
    try {
      response = await fetch(path, init);
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      continue; // 这个写法连请求都发不出去,换下一个
    }
    if (response.status === 404) {
      throw new OpenAIImageError(
        '宿主转发路由返回 404:可能是本机酒馆没有 /proxy,也可能是接口路径写错。SillyTavern(Node)需要 config.yaml 里 enableCorsProxy: true。',
        404,
      );
    }
    if (await isHostSpaFallback(response)) {
      sawSpaFallback = true;
      continue; // 没命中路由,换一种写法再试
    }
    // 宿主不解压转发体(见 decodeProxyBody),这一条腿必须在这里补上
    return decodeProxyBody(response);
  }

  if (sawSpaFallback) {
    const version = await hostVersion();
    throw new OpenAIImageError(
      '宿主转发路由 /proxy 没命中:拿到的是本机酒馆的前端页面,不是目标响应。' +
        'TauriTavern 需要含该路由的构建(自 Canary 2026.11.16 起;当前主线 2.5.1)' +
        `${version ? `,本机检测到 ${version}` : ''}。`,
    );
  }
  throw new OpenAIImageError(
    '浏览器直连被跨域拦截,宿主转发路由也连不上。TauriTavern 需要含 /proxy 的构建;SillyTavern 需要在 config.yaml 打开 enableCorsProxy。',
  );
}

/**
 * 从 b64 载荷的魔数判图片格式:**站方不一定回 PNG**(实测 img.pipiwangcom.com 的 image-2 回
 * JPEG,image-1 回 PNG)。写死 `image/png` 会让 JPEG 以 `.png` 扩展名落盘,扩展名与内容不符,
 * 图库/侧写/上传校验都可能因此出错。
 * 只解前 32 个 base64 字符(≈24 字节)就够判魔数,不必把整段图解一遍。
 */
function sniffImageFormat(b64: string): { format: string; mime: string } {
  let head = '';
  try {
    head = atob(b64.slice(0, 32));
  } catch {
    return { format: 'png', mime: 'image/png' };
  }
  const b = (index: number) => head.charCodeAt(index);
  if (b(0) === 0x89 && b(1) === 0x50 && b(2) === 0x4e && b(3) === 0x47) {
    return { format: 'png', mime: 'image/png' };
  }
  if (b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff) return { format: 'jpg', mime: 'image/jpeg' };
  if (head.slice(8, 12) === 'WEBP') return { format: 'webp', mime: 'image/webp' };
  return { format: 'png', mime: 'image/png' }; // 认不出按 PNG,与改动前一致
}

interface OpenAIImagesResponse {
  data?: Array<{ b64_json?: unknown; url?: unknown }>;
}

/**
 * 读 JSON,失败时把「到底收到了什么」一并报出来。
 *
 * 这类故障只说「不是 JSON」是没法排查的。最典型的一种:
 * TauriTavern 的 `/proxy` 把目标的 `content-encoding` 逐字复制给页面,而 WebView
 * **不解码被拦截的响应**(Chromium 只对真实网络响应做内容解码),于是压缩体原样送达,
 * JSON.parse 读到的是二进制。其 reqwest 又是 `default-features = false`(没开任何解压 feature),
 * 中转站回 Brotli 时就是这种情况 —— 所以错误里必须点出 content-encoding。
 */
async function readJson<T>(response: Response, label: string): Promise<T> {
  const contentType = response.headers.get('content-type') ?? '';
  const encoding = response.headers.get('content-encoding') ?? '';
  const raw = await response.text().catch(() => '');
  try {
    return JSON.parse(raw) as T;
  } catch {
    // 控制引用:只留可打印字符,免得整段二进制灌进 toast
    const head = raw.slice(0, 100).replace(/[^ -~\n]/g, '.');
    const hint = encoding
      ? `响应带了 content-encoding: ${encoding},而宿主转发把压缩体原样送到了页面(WebView 不解码被拦截的响应)。` +
        '这是 TauriTavern 的 /proxy 已知缺陷;可请中转站开启 CORS 后走直连,或等 TauriTavern 修复。'
      : '';
    throw new OpenAIImageError(
      `${label}:响应不是 JSON(content-type: ${contentType || '无'},共 ${raw.length} 字节,开头「${head}」)。${hint}`,
      response.status,
    );
  }
}


/**
 * 从响应里取出图片。优先 b64_json(内联字节,无跨域问题);
 * 取不到再回落 url——那条 URL 在站方自己的 CDN 上,浏览器直连可能被 CORS 挡,
 * 故按 blob 下载后再交给 object URL,并把 revoke 一并交出去(与直连 ComfyUI 同款)。
 */
async function extractImage(data: OpenAIImagesResponse, signal?: AbortSignal): Promise<ComfyImageResult> {
  const first = Array.isArray(data.data) ? data.data[0] : undefined;
  const b64 = typeof first?.b64_json === 'string' ? first.b64_json : '';
  if (b64) {
    const kind = sniffImageFormat(b64);
    return {
      url: `data:${kind.mime};base64,${b64}`,
      filename: `relay-${Date.now()}.${kind.format}`,
      format: kind.format,
      revoke() {},
    };
  }

  const remote = typeof first?.url === 'string' ? first.url : '';
  if (!remote) throw new OpenAIImageError('中转站未返回图片数据');
  // 站方 CDN 通常同样不发 CORS 头,故走同一条通道(另一来源 = TauriTavern 会再弹一次授权)
  const response = await proxyFetch(remote, { signal });
  if (!response.ok) throw await httpError(response, '下载中转站返回的图片失败');
  const encoding = response.headers.get('content-encoding') ?? '';
  if (encoding) {
    // 同一个转发缺陷:压缩体原样送到页面,blob() 拿到的是坏字节,存盘就是一张损坏的图
    throw new OpenAIImageError(
      `下载图片时响应仍是压缩体(content-encoding: ${encoding}),宿主转发未解压;直接存盘只会得到损坏的文件。`,
      response.status,
    );
  }
  const blob = await response.blob();
  const raw = (blob.type.split('/').pop() || 'png').toLowerCase();
  const format = raw === 'jpeg' ? 'jpg' : raw;
  const objectUrl = URL.createObjectURL(blob);
  return {
    url: objectUrl,
    filename: `relay-${Date.now()}.${format}`,
    format,
    revoke: () => URL.revokeObjectURL(objectUrl),
  };
}

/**
 * 轻量探针:打 `GET /v1/models` 确认地址与 Key 可用,并顺带核对模型名在不在列表里。
 * 与 NAI 的「测试连接」同款——只验证凭据与地址,不真的出一张图浪费钱。
 */
export async function testOpenAIConnection(
  conn: OpenAIImageConn,
  signal?: AbortSignal,
): Promise<{ message: string }> {
  if (!conn.url.trim()) throw new OpenAIImageError('请先填写中转站接口地址');
  if (!conn.key.trim()) throw new OpenAIImageError('请先填写 API Key');
  const response = await proxyFetch(openAIEndpoint(conn.url, 'models'), {
    headers: requestHeaders(conn.key),
    signal,
  });
  if (!response.ok) throw await httpError(response, '连接中转站失败');
  const data = await readJson<{ data?: Array<{ id?: unknown }> }>(response, '读取模型列表失败');
  const ids = Array.isArray(data.data)
    ? data.data.flatMap(item => (typeof item?.id === 'string' ? [item.id] : []))
    : [];
  const model = conn.model.trim();
  if (ids.length && model && !ids.includes(model)) {
    return { message: `连接正常,但模型列表里没有「${model}」,请核对模型名` };
  }
  return { message: `连接正常${model ? `:模型「${model}」` : ''}` };
}

export interface OpenAIGenerateValues {
  /** 正向提示词(自然语言优先,danbooru tag 兜底)。 */
  prompt: string;
  /** 画幅方向;具体像素取渠道页配的横竖尺寸。 */
  size: Orientation;
}

/** 出一次图。不做闸门、不落盘、不显示——落盘与显示是调用方(generate.ts 的调用者)的事。 */
export async function generateOpenAIImage(
  conn: OpenAIImageConn,
  values: OpenAIGenerateValues,
  signal?: AbortSignal,
): Promise<ComfyImageResult> {
  if (!conn.url.trim()) throw new OpenAIImageError('请先填写中转站接口地址');
  if (!conn.key.trim()) throw new OpenAIImageError('请先填写 API Key');
  if (!conn.model.trim()) throw new OpenAIImageError('请先填写模型名');
  const px = parseSize(pickSize(conn, values.size));
  if (!px) throw new OpenAIImageError('请先在渠道页填好横竖尺寸(如 832×1216)');
  const prompt = values.prompt.trim();
  if (!prompt) throw new OpenAIImageError('提示词为空,无法出图');

  const response = await proxyFetch(openAIEndpoint(conn.url), {
    method: 'POST',
    headers: requestHeaders(conn.key),
    body: JSON.stringify({
      model: conn.model.trim(),
      prompt,
      n: 1,
      size: `${px.width}x${px.height}`,
      // 实测该站支持;不支持时会退回 data[0].url,extractImage 已兜住。
      response_format: 'b64_json',
      // 非标准字段,只在预设显式开启时才带(严格的站收到不认识的参数会 400)
      ...(conn.nsfw ? { nsfw: true } : {}),
    }),
    signal,
  });
  if (!response.ok) throw await httpError(response, '中转站出图失败');
  const data = await readJson<OpenAIImagesResponse>(response, '中转站出图响应无法解析');
  return extractImage(data, signal);
}

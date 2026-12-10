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

import type { ComfyImageResult } from '@/backends/comfyui';
import { parseSize, pickSize, type Orientation, type SizePair } from '@/backends/size';

export interface OpenAIImageConn extends SizePair {
  url: string;
  key: string;
  model: string;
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

interface OpenAIImagesResponse {
  data?: Array<{ b64_json?: unknown; url?: unknown }>;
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
    return {
      url: `data:image/png;base64,${b64}`,
      filename: `relay-${Date.now()}.png`,
      format: 'png',
      revoke() {},
    };
  }

  const remote = typeof first?.url === 'string' ? first.url : '';
  if (!remote) throw new OpenAIImageError('中转站未返回图片数据');
  const response = await fetch(remote, { signal });
  if (!response.ok) throw await httpError(response, '下载中转站返回的图片失败');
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
  const response = await fetch(openAIEndpoint(conn.url, 'models'), {
    headers: requestHeaders(conn.key),
    signal,
  });
  if (!response.ok) throw await httpError(response, '连接中转站失败');
  const data = (await response.json().catch(() => null)) as
    | { data?: Array<{ id?: unknown }> }
    | null;
  const ids = Array.isArray(data?.data)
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

  const response = await fetch(openAIEndpoint(conn.url), {
    method: 'POST',
    headers: requestHeaders(conn.key),
    body: JSON.stringify({
      model: conn.model.trim(),
      prompt,
      n: 1,
      size: `${px.width}x${px.height}`,
      // 实测该站支持;不支持时会退回 data[0].url,extractImage 已兜住。
      response_format: 'b64_json',
    }),
    signal,
  });
  if (!response.ok) throw await httpError(response, '中转站出图失败');
  const data = (await response.json().catch(() => null)) as OpenAIImagesResponse | null;
  if (!data) throw new OpenAIImageError('中转站返回的不是 JSON');
  return extractImage(data, signal);
}

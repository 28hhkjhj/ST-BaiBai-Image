import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 解码器本体是 wasm(单测跑在 Node,没有那份 .wasm 资产),故整段替换成可控替身:
 * 这里要锁的是「什么时候解、解完怎么交还下游」,不是第三方解码算法本身。
 */
vi.mock('./brotli', () => ({ decompressBrotli: vi.fn(async (bytes: Uint8Array) => bytes) }));

import { decompressBrotli } from './brotli';
import {
  generateOpenAIImage,
  openAIEndpoint,
  OpenAIImageError,
  testOpenAIConnection,
} from './openaiImages';

const conn = {
  url: 'https://relay.example.com',
  key: 'sk-test',
  model: 'gpt-image-2.6-flare',
  portraitSize: '832×1216',
  landscapeSize: '1216×832',
};

/** 造一个 fetch 替身:记录每次请求,并按给定响应返回。 */
function stubFetch(makeResponse: () => Response): Array<{ url: string; init?: RequestInit }> {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return makeResponse();
  });
  return calls;
}

function jsonResponse(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...extra },
  });
}

function sentBody(call: { init?: RequestInit }): Record<string, unknown> {
  return JSON.parse(String(call.init?.body)) as Record<string, unknown>;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('openAIEndpoint', () => {
  it('根地址自动补 /v1/images/generations', () => {
    expect(openAIEndpoint('https://relay.example.com')).toBe(
      'https://relay.example.com/v1/images/generations',
    );
  });

  it('尾斜杠不产生空段', () => {
    expect(openAIEndpoint('https://relay.example.com///')).toBe(
      'https://relay.example.com/v1/images/generations',
    );
  });

  it('已经写到 /v1 时不再叠一层', () => {
    expect(openAIEndpoint('https://relay.example.com/v1')).toBe(
      'https://relay.example.com/v1/images/generations',
    );
  });

  it('写全整条端点时原样使用', () => {
    expect(openAIEndpoint('https://relay.example.com/v1/images/generations')).toBe(
      'https://relay.example.com/v1/images/generations',
    );
  });

  it('空地址抛可读错误', () => {
    expect(() => openAIEndpoint('   ')).toThrow(OpenAIImageError);
  });
});

describe('generateOpenAIImage', () => {
  it('按画幅方向取对应尺寸、拼成 WxH,并把 b64 包成 data URL', async () => {
    const calls = stubFetch(() => jsonResponse({ data: [{ b64_json: 'AAAA' }] }));
    const result = await generateOpenAIImage(conn, {
      prompt: '1girl, moonlight',
      size: 'landscape',
    });

    expect(result.url).toBe('data:image/png;base64,AAAA');
    expect(result.format).toBe('png');
    result.revoke();
    expect(calls[0].url).toBe('https://relay.example.com/v1/images/generations');
    expect(sentBody(calls[0])).toMatchObject({
      model: 'gpt-image-2.6-flare',
      prompt: '1girl, moonlight',
      n: 1,
      size: '1216x832',
      response_format: 'b64_json',
    });
    expect((calls[0].init?.headers as Record<string, string>).Authorization).toBe('Bearer sk-test');
  });

  it('竖屏取竖屏尺寸', async () => {
    const calls = stubFetch(() => jsonResponse({ data: [{ b64_json: 'BBBB' }] }));
    await generateOpenAIImage(conn, { prompt: 'x', size: 'portrait' });
    expect(sentBody(calls[0]).size).toBe('832x1216');
  });

  it('站方不支持 b64_json 时回落 data[0].url', async () => {
    const fetchMock = vi.fn(async (url: string) =>
      url.startsWith('https://cdn.example.com')
        ? new Response(new Blob(['x'], { type: 'image/jpeg' }), { status: 200 })
        : jsonResponse({ data: [{ url: 'https://cdn.example.com/a.jpg' }] }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await generateOpenAIImage(conn, { prompt: 'x', size: 'portrait' });
    expect(result.url.startsWith('blob:')).toBe(true);
    expect(result.format).toBe('jpg');
    result.revoke();
  });

  it('提示词为空直接抛错,不发请求', async () => {
    const calls = stubFetch(() => jsonResponse({ data: [{ b64_json: 'AAAA' }] }));
    await expect(
      generateOpenAIImage(conn, { prompt: '   ', size: 'portrait' }),
    ).rejects.toThrow(OpenAIImageError);
    expect(calls).toHaveLength(0);
  });

  it('横竖尺寸没填时抛错而不是发一个没尺寸的请求', async () => {
    const calls = stubFetch(() => jsonResponse({ data: [{ b64_json: 'AAAA' }] }));
    await expect(
      generateOpenAIImage({ ...conn, portraitSize: '' }, { prompt: 'x', size: 'portrait' }),
    ).rejects.toThrow(/尺寸/);
    expect(calls).toHaveLength(0);
  });

  it('HTTP 错误带上 status,便于上层按配置错误/限流分流', async () => {
    stubFetch(() => new Response('invalid api key', { status: 401 }));
    await expect(
      generateOpenAIImage(conn, { prompt: 'x', size: 'portrait' }),
    ).rejects.toMatchObject({ status: 401 });
  });

  it('返回里没有图片数据时抛错', async () => {
    stubFetch(() => jsonResponse({ data: [] }));
    await expect(
      generateOpenAIImage(conn, { prompt: 'x', size: 'portrait' }),
    ).rejects.toThrow(/未返回图片数据/);
  });

  it('缺 Key / 缺模型名时不发请求', async () => {
    const calls = stubFetch(() => jsonResponse({ data: [{ b64_json: 'AAAA' }] }));
    await expect(
      generateOpenAIImage({ ...conn, key: '  ' }, { prompt: 'x', size: 'portrait' }),
    ).rejects.toThrow(/API Key/);
    await expect(
      generateOpenAIImage({ ...conn, model: '' }, { prompt: 'x', size: 'portrait' }),
    ).rejects.toThrow(/模型名/);
    expect(calls).toHaveLength(0);
  });
});

describe('testOpenAIConnection', () => {
  it('打 /v1/models 并确认模型在列表里', async () => {
    const calls = stubFetch(() => jsonResponse({ data: [{ id: 'gpt-image-2.6-flare' }] }));
    const result = await testOpenAIConnection(conn);
    expect(calls[0].url).toBe('https://relay.example.com/v1/models');
    expect(result.message).toContain('连接正常');
  });

  it('模型不在列表里时明确提示核对', async () => {
    stubFetch(() => jsonResponse({ data: [{ id: 'gpt-image-2.5-flare' }] }));
    const result = await testOpenAIConnection(conn);
    expect(result.message).toContain('没有');
  });

  it('非 2xx 抛带 status 的错误', async () => {
    stubFetch(() => new Response('nope', { status: 403 }));
    await expect(testOpenAIConnection(conn)).rejects.toMatchObject({ status: 403 });
  });
});

/**
 * 中转站普遍不发 CORS 头,浏览器直连必挂 —— 这条腿只能靠宿主转发路由。
 * 单测跑在 Node 里没有跨域,故用「直连抛 TypeError」模拟浏览器的拦截。
 */
describe('跨域被拦时回退宿主转发路由 /proxy', () => {
  /** 直连抛 TypeError(浏览器 CORS 拦截的形态),转发路由正常响应。 */
  function stubBlockedDirect(proxyResponse: () => Response) {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      calls.push(url);
      if (url.startsWith('http')) throw new TypeError('Failed to fetch');
      return proxyResponse();
    });
    return calls;
  }

  it('出图走 /proxy,目标地址先做百分号编码', async () => {
    const calls = stubBlockedDirect(() => jsonResponse({ data: [{ b64_json: 'DDDD' }] }));
    const result = await generateOpenAIImage(conn, { prompt: '1girl', size: 'portrait' });

    expect(result.url).toBe('data:image/png;base64,DDDD');
    expect(calls[0]).toBe('https://relay.example.com/v1/images/generations');
    expect(calls[1]).toBe(
      `/proxy/${encodeURIComponent('https://relay.example.com/v1/images/generations')}`,
    );
  });

  it('测试连接同样走 /proxy', async () => {
    const calls = stubBlockedDirect(() => jsonResponse({ data: [{ id: 'gpt-image-2.6-flare' }] }));
    const result = await testOpenAIConnection(conn);
    expect(result.message).toContain('连接正常');
    expect(calls[1]).toBe(`/proxy/${encodeURIComponent('https://relay.example.com/v1/models')}`);
  });

  it('用户主动取消不换通道(AbortError 直接抛出)', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      calls.push(url);
      throw new DOMException('已取消', 'AbortError');
    });
    await expect(
      generateOpenAIImage(conn, { prompt: 'x', size: 'portrait' }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(calls).toHaveLength(1);
  });

  it('转发路由返回 404(酒馆没开 /proxy)时给出可操作的提示', async () => {
    stubBlockedDirect(() => new Response('CORS proxy is disabled.', { status: 404 }));
    await expect(
      generateOpenAIImage(conn, { prompt: 'x', size: 'portrait' }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(generateOpenAIImage(conn, { prompt: 'x', size: 'portrait' })).rejects.toThrow(
      /proxy/,
    );
  });

  it('直连成功就不走转发(不产生多余请求)', async () => {
    const calls = stubFetch(() => jsonResponse({ data: [{ b64_json: 'EEEE' }] }));
    await generateOpenAIImage(conn, { prompt: 'x', size: 'portrait' });
    expect(calls).toHaveLength(1);
    expect(calls[0].url.startsWith('https://')).toBe(true);
  });
});

/**
 * TauriTavern 的 /proxy 会把目标的 content-encoding 逐字复制给页面,而 WebView 不解码
 * 被拦截的响应 —— 中转站回 Brotli 时,JSON.parse 读到的就是压缩字节。
 * 这里锁住「错误必须点出 content-encoding」,否则这个故障根本没有可排查的线索。
 */
describe('压缩体被原样送到页面时的报错', () => {
  it('JSON 解析失败时点出 content-encoding 与 body 开头', async () => {
    vi.stubGlobal('fetch', async () =>
      new Response('�\u000b\u0001\u0002binary-brotli', {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'br' },
      }),
    );
    await expect(
      generateOpenAIImage(conn, { prompt: 'x', size: 'portrait' }),
    ).rejects.toThrow(/content-encoding: br/);
  });

  it('测试连接不再把解析失败静默吞掉', async () => {
    vi.stubGlobal('fetch', async () =>
      new Response('not json at all', {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' },
      }),
    );
    await expect(testOpenAIConnection(conn)).rejects.toThrow(/content-encoding: gzip/);
  });

  it('下载图片时若仍是压缩体,直接报错而不是存一张坏图', async () => {
    vi.stubGlobal('fetch', async (url: string) =>
      url.startsWith('https://cdn.example.com')
        ? new Response('binary', { status: 200, headers: { 'Content-Encoding': 'br' } })
        : jsonResponse({ data: [{ url: 'https://cdn.example.com/a.png' }] }),
    );
    await expect(
      generateOpenAIImage(conn, { prompt: 'x', size: 'portrait' }),
    ).rejects.toThrow(/压缩体/);
  });
});

/**
 * 转发通道上残留的压缩体必须由插件自己解开:宿主(如 TauriTavern 的 /proxy)不解压转发体,
 * 而 WebView 不解码被拦截的响应 —— 不解就是「不是 JSON」。
 * 反向也必须锁住:**直连路径绝不能解**(浏览器已解压,但 content-encoding 头仍在,照头再解会解坏)。
 */
describe('转发通道的压缩体由插件自己解开', () => {
  // 解码器替身的调用次数按用例清零,否则「直连不调它」那条断言会被前一个用例污染
  beforeEach(() => vi.mocked(decompressBrotli).mockClear());

  const payload = () => new TextEncoder().encode(JSON.stringify({ data: [{ b64_json: 'GGGG' }] }));

  /** 直连抛 TypeError(浏览器 CORS 拦截的形态),转发路由回给定的响应。 */
  function stubProxyResponse(make: () => Response) {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      calls.push(url);
      if (url.startsWith('http')) throw new TypeError('Failed to fetch');
      return make();
    });
    return calls;
  }

  async function gzipBytes(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  it('gzip:解压后照常出图,且解压头被删掉', async () => {
    const gz = await gzipBytes(payload());
    stubProxyResponse(
      () =>
        new Response(gz.slice(), {
          headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' },
        }) as Response,
    );
    const result = await generateOpenAIImage(conn, { prompt: 'x', size: 'portrait' });
    expect(result.url).toBe('data:image/png;base64,GGGG');
  });

  it('br:交给自带解码器(Web 平台没有 br)', async () => {
    stubProxyResponse(
      () =>
        new Response(new Uint8Array([1, 2, 3]), {
          headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'br' },
        }),
    );
    vi.mocked(decompressBrotli).mockImplementationOnce(async () => payload());
    const result = await generateOpenAIImage(conn, { prompt: 'x', size: 'portrait' });
    expect(result.url).toBe('data:image/png;base64,GGGG');
  });

  it('直连响应即使带着 content-encoding 头也不解压(浏览器已经解过了)', async () => {
    vi.stubGlobal('fetch', async () =>
      jsonResponse({ data: [{ b64_json: 'HHHH' }] }, 200, { 'Content-Encoding': 'gzip' }),
    );
    const result = await generateOpenAIImage(conn, { prompt: 'x', size: 'portrait' });
    expect(result.url).toBe('data:image/png;base64,HHHH');
    expect(vi.mocked(decompressBrotli)).not.toHaveBeenCalled();
  });

  it('解压失败时把原字节交还下游,由 JSON 报错点出 content-encoding', async () => {
    stubProxyResponse(
      () =>
        new Response('not really brotli', {
          headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'br' },
        }),
    );
    vi.mocked(decompressBrotli).mockImplementationOnce(async () => {
      throw new Error('bad brotli');
    });
    await expect(generateOpenAIImage(conn, { prompt: 'x', size: 'portrait' })).rejects.toThrow(
      /content-encoding: br/,
    );
  });
});

/**
 * 宿主缺 /proxy 路由时,未命中的请求会落到 webview 资产兜底,回一个 200 + text/html 的
 * 前端首页(实测 TauriTavern 是 831 KB)。它冒充成「响应」,只看状态码发现不了 ——
 * 所以必须识别出来、换写法重试,并在最终报错里点明「该更新酒馆」。
 */
describe('宿主没有 /proxy 路由时(SPA 兜底)', () => {
  const spaHtml = () =>
    '<!DOCTYPE html><html><head><title>TauriTavern</title><base href="/"></head></html>';

  const spaResponse = () =>
    new Response(spaHtml(), { status: 200, headers: { 'Content-Type': 'text/html' } }) as Response;

  it('编码写法落到兜底时,自动改用原始写法并成功', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      calls.push(url);
      if (url.startsWith('http')) throw new TypeError('Failed to fetch');
      if (url.startsWith('/proxy/https%3A')) return spaResponse();
      return jsonResponse({ data: [{ b64_json: 'IIII' }] });
    });
    const result = await generateOpenAIImage(conn, { prompt: 'x', size: 'portrait' });
    expect(result.url).toBe('data:image/png;base64,IIII');
    expect(calls[1]).toBe(`/proxy/${encodeURIComponent('https://relay.example.com/v1/images/generations')}`);
    expect(calls[2]).toBe('/proxy/https://relay.example.com/v1/images/generations');
  });

  it('两种写法都落到兜底时,报错点明路由没命中并带上本机版本', async () => {
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.startsWith('http')) throw new TypeError('Failed to fetch');
      if (url === '/version') return jsonResponse({ tauriVersion: '2.3.0', pkgVersion: '1.19.0' });
      return spaResponse();
    });
    await expect(generateOpenAIImage(conn, { prompt: 'x', size: 'portrait' })).rejects.toThrow(
      /没命中.*TauriTavern 2\.3\.0/s,
    );
  });

  it('目标自己回的 HTML(如 Cloudflare 挑战页)不算兜底,照常报 content-type', async () => {
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.startsWith('http')) throw new TypeError('Failed to fetch');
      return new Response('<html><body>Just a moment…</body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      });
    });
    await expect(generateOpenAIImage(conn, { prompt: 'x', size: 'portrait' })).rejects.toThrow(
      /content-type: text\/html/,
    );
  });
});

/**
 * 站方不一定回 PNG:img.pipiwangcom.com 的 image-2 实测回 JPEG。b64 分支写死 image/png 会让
 * JPEG 以 .png 扩展名落盘 —— 扩展名与内容不符,图库/上传校验都可能因此出错。
 */
describe('b64 载荷按魔数判格式', () => {
  /** 造一段足够长的假图(base64 前 32 字符里不能出现 `=`,否则 atob 会拒解)。 */
  const fakeImage = (magic: number[]): string =>
    btoa(String.fromCharCode(...magic, ...new Array<number>(40).fill(0x41)));

  it('JPEG 魔数 → jpg 与 image/jpeg', async () => {
    vi.stubGlobal('fetch', async () =>
      jsonResponse({ data: [{ b64_json: fakeImage([0xff, 0xd8, 0xff, 0xe0]) }] }),
    );
    const result = await generateOpenAIImage(conn, { prompt: 'x', size: 'portrait' });
    expect(result.format).toBe('jpg');
    expect(result.url.startsWith('data:image/jpeg;base64,')).toBe(true);
    expect(result.filename.endsWith('.jpg')).toBe(true);
  });

  it('PNG 魔数仍按 png', async () => {
    vi.stubGlobal('fetch', async () =>
      jsonResponse({ data: [{ b64_json: fakeImage([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) }] }),
    );
    const result = await generateOpenAIImage(conn, { prompt: 'x', size: 'portrait' });
    expect(result.format).toBe('png');
    expect(result.url.startsWith('data:image/png;base64,')).toBe(true);
  });

  it('WEBP 魔数 → webp', async () => {
    const riff = [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50];
    vi.stubGlobal('fetch', async () => jsonResponse({ data: [{ b64_json: fakeImage(riff) }] }));
    const result = await generateOpenAIImage(conn, { prompt: 'x', size: 'portrait' });
    expect(result.format).toBe('webp');
  });
});

/**
 * nsfw 是 pipi 智绘 Grok image-2 的专用非标准参数。它只应在预设显式开启时出现:
 * 其它站不认这个字段(实测 NexaVlinks 忽略,但严格的站会 400),所以「关 = 完全不发」。
 */
describe('NSFW 字段按预设开关决定发不发', () => {
  it('开着 → 请求体带 nsfw: true', async () => {
    const calls = stubFetch(() => jsonResponse({ data: [{ b64_json: 'AAAA' }] }));
    await generateOpenAIImage({ ...conn, nsfw: true }, { prompt: 'x', size: 'portrait' });
    expect(sentBody(calls[0])).toMatchObject({ nsfw: true });
  });

  it('关着或缺省 → 请求体里根本没有这个键', async () => {
    const off = stubFetch(() => jsonResponse({ data: [{ b64_json: 'AAAA' }] }));
    await generateOpenAIImage({ ...conn, nsfw: false }, { prompt: 'x', size: 'portrait' });
    expect(Object.keys(sentBody(off[0]))).not.toContain('nsfw');

    vi.unstubAllGlobals();
    const absent = stubFetch(() => jsonResponse({ data: [{ b64_json: 'AAAA' }] }));
    await generateOpenAIImage(conn, { prompt: 'x', size: 'portrait' });
    expect(Object.keys(sentBody(absent[0]))).not.toContain('nsfw');
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 中转站预设(站点地址 + Key + 模型名)的解析与存量折叠。
 *
 * 起因是「几个中转站换着用」:切预设要一次换掉地址、Key、模型三样,而它们原本平铺在渠道级,
 * 每次换站都得重填三处。现在以预设为**唯一真源**,渠道级不再留第二份。
 *
 * 与 NAI 接入点库同侧、与画师串库相反的两条口径:
 * 1. 连接三要素里的地址是必需品,activePresetId 悬空时**回落**内置第一条(不是清空、不是不选)——
 *    回落只是换个出口,出错会当场报连接失败;
 * 2. 内置预设在 settings 之外(只读、随版本更新),故「我的预设」允许为空。
 */

const mocks = vi.hoisted(() => ({
  context: null as Record<string, unknown> | null,
}));

vi.mock('@/st/context', () => ({
  getContext: () => mocks.context,
}));

async function hydrateWithOpenAI(openai: Record<string, unknown> | undefined) {
  mocks.context = {
    extensionSettings: { baibai_image: openai === undefined ? {} : { openai } },
    saveSettingsDebounced: vi.fn(),
  };
  const mod = await import('@/state/settings');
  await mod.hydrateSettings();
  return mod;
}

describe('中转站预设 · 出厂与解析', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal('toastr', { info: vi.fn(), success: vi.fn(), error: vi.fn() });
    // hydrateSettings 会绑共享渠道的 window 事件监听;测试环境是 node,没有 window
    vi.stubGlobal('window', { addEventListener: vi.fn(), dispatchEvent: vi.fn() });
  });

  it('新装时选择第一条模板，所有内置预设保留站点和模型且不携带密钥', async () => {
    const mod = await hydrateWithOpenAI(undefined);
    expect(mod.settings.openai.presets).toEqual([]);
    expect(mod.settings.openai.activePresetId).toBe(mod.BUILTIN_OPENAI_PRESETS[0].id);

    const preset = mod.activeOpenAIPreset();
    expect(preset.url).toBe(mod.BUILTIN_OPENAI_PRESETS[0].url);
    expect(mod.activeOpenAIConn().key === '').toBe(true);
    for (const template of mod.BUILTIN_OPENAI_PRESETS) {
      expect(template.url).toMatch(/^https:\/\//);
      expect(template.model.trim()).not.toBe('');
      expect(template.key === '').toBe(true);
    }
  });

  it('内置预设不入 settings,但可被解析', async () => {
    const mod = await hydrateWithOpenAI(undefined);
    expect(mod.settings.openai.presets).toHaveLength(0);
    expect(mod.isBuiltinOpenAIPreset(mod.BUILTIN_OPENAI_PRESETS[0].id)).toBe(true);
    expect(mod.isBuiltinOpenAIPreset('oap_whatever')).toBe(false);
    expect(mod.openaiPresetFor(mod.BUILTIN_OPENAI_PRESETS[1].id)?.url).toBe(
      mod.BUILTIN_OPENAI_PRESETS[1].url,
    );
    expect(mod.openaiPresetFor('不存在')).toBeNull();
  });

  it('activeOpenAIConn 带出渠道级横竖尺寸(后端要的窄化形状)', async () => {
    const mod = await hydrateWithOpenAI({ portraitSize: '1024×1536', landscapeSize: '1536×1024' });
    const conn = mod.activeOpenAIConn();
    expect(conn.portraitSize).toBe('1024×1536');
    expect(conn.landscapeSize).toBe('1536×1024');
    // 三要素来自预设,不是渠道级
    expect(conn.model).toBe(mod.BUILTIN_OPENAI_PRESETS[0].model);
  });
});

describe('中转站预设 · 存量折叠', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal('toastr', { info: vi.fn(), success: vi.fn(), error: vi.fn() });
    // hydrateSettings 会绑共享渠道的 window 事件监听;测试环境是 node,没有 window
    vi.stubGlobal('window', { addEventListener: vi.fn(), dispatchEvent: vi.fn() });
  });

  it('旧版平铺的地址/Key/模型折成一条「原渠道」预设并被选中', async () => {
    const mod = await hydrateWithOpenAI({
      url: 'https://old.example.com',
      key: 'sk-old',
      model: 'old-model',
    });
    expect(mod.settings.openai.presets).toHaveLength(1);
    const legacy = mod.settings.openai.presets[0];
    expect(legacy).toMatchObject({ name: '原渠道', url: 'https://old.example.com', key: 'sk-old', model: 'old-model' });
    expect(mod.settings.openai.activePresetId).toBe(legacy.id);
    expect(mod.activeOpenAIConn().model).toBe('old-model');
  });

  it('折完不留平铺字段,再加载一次不会重复折', async () => {
    const mod = await hydrateWithOpenAI({ url: 'https://old.example.com', key: 'sk-old', model: 'old-model' });
    expect(mod.settings.openai.url).toBe('');

    // 第二次 hydrate:此时存的是「已迁移」的形状(平铺字段为空、预设里有那一条)
    const again = await hydrateWithOpenAI({
      presets: mod.settings.openai.presets,
      activePresetId: mod.settings.openai.activePresetId,
    });
    expect(again.settings.openai.presets).toHaveLength(1);
    expect(again.settings.openai.presets[0].name).toBe('原渠道');
  });

  it('用户特意填过的 Key 绝不被内置默认值顶掉', async () => {
    const mod = await hydrateWithOpenAI({
      presets: [{ id: 'oap_1', name: '主力站', url: 'https://mine.example.com', key: '', model: 'image-2' }],
      activePresetId: 'oap_1',
    });
    const mine = mod.settings.openai.presets[0];
    expect(mine.key).toBe(''); // 清空就是「不想用那把」,不回落
    expect(mod.activeOpenAIConn().key).toBe('');
    expect(mod.activeOpenAIConn().url).toBe('https://mine.example.com');
  });
});

describe('中转站预设 · 脏数据与悬空 id', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal('toastr', { info: vi.fn(), success: vi.fn(), error: vi.fn() });
    // hydrateSettings 会绑共享渠道的 window 事件监听;测试环境是 node,没有 window
    vi.stubGlobal('window', { addEventListener: vi.fn(), dispatchEvent: vi.fn() });
  });

  it('缺名称/缺 id 的预设逐项补全,不会产出空 id', async () => {
    const mod = await hydrateWithOpenAI({
      presets: [{ url: 'https://a.example.com' }, { id: 'oap_x', name: '  ', model: 'image-1' }],
    });
    const [first, second] = mod.settings.openai.presets;
    expect(first.id).toBeTruthy();
    expect(first.name).toBe('预设 1');
    expect(second.name).toBe('预设 2');
  });

  it('activePresetId 悬空:有用户预设就回落第一条,没有就回内置第一条', async () => {
    const withUser = await hydrateWithOpenAI({
      presets: [{ id: 'oap_a', name: 'A', url: 'https://a.example.com', key: 'k', model: 'm' }],
      activePresetId: 'oap_已删除',
    });
    expect(withUser.settings.openai.activePresetId).toBe('oap_a');

    vi.resetModules();
    const withoutUser = await hydrateWithOpenAI({ presets: [], activePresetId: 'oap_已删除' });
    expect(withoutUser.settings.openai.activePresetId).toBe(withoutUser.BUILTIN_OPENAI_PRESETS[0].id);
  });

  it('presets 不是数组时按空库处理', async () => {
    const mod = await hydrateWithOpenAI({ presets: 'oops' });
    expect(mod.settings.openai.presets).toEqual([]);
  });
});

describe('中转站预设 · NSFW 开关(只属于支持它的那条预设)', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal('toastr', { info: vi.fn(), success: vi.fn(), error: vi.fn() });
    vi.stubGlobal('window', { addEventListener: vi.fn(), dispatchEvent: vi.fn() });
  });

  it('内置:只有 pipi image-2 开着,其余关(别的站不认这个非标准参数)', async () => {
    const mod = await hydrateWithOpenAI(undefined);
    const byId = new Map(mod.BUILTIN_OPENAI_PRESETS.map(p => [p.id, p]));
    expect(byId.get('bi_openai_pipi_image2')?.nsfw).toBe(true);
    expect(byId.get('bi_openai_pipi_image1')?.nsfw).toBe(false);
    expect(byId.get('bi_openai_nexa')?.nsfw).toBe(false);
  });

  it('activeOpenAIConn 把开关带出去(后端据此决定发不发那个字段)', async () => {
    const mod = await hydrateWithOpenAI(undefined);
    expect(mod.activeOpenAIConn().nsfw).toBe(false); // 默认选中 NexaVlinks
    mod.settings.openai.activePresetId = 'bi_openai_pipi_image2';
    expect(mod.activeOpenAIConn().nsfw).toBe(true);
  });

  it('新预设默认关;只认显式 true(缺字段与脏值一律关)', async () => {
    const mod = await hydrateWithOpenAI({
      presets: [{ id: 'oap_a', name: 'A', url: 'https://a', key: 'k', model: 'image-2' }],
    });
    expect(mod.settings.openai.presets[0].nsfw).toBe(false);
    expect(mod.newOpenAIPreset().nsfw).toBe(false);

    vi.resetModules();
    const dirty = await hydrateWithOpenAI({
      presets: [
        { id: 'oap_t', name: 'T', url: 'https://t', key: 'k', model: 'm', nsfw: true },
        { id: 'oap_f', name: 'F', url: 'https://f', key: 'k', model: 'm', nsfw: 'yes' },
      ],
    });
    expect(dirty.settings.openai.presets[0].nsfw).toBe(true);
    expect(dirty.settings.openai.presets[1].nsfw).toBe(false);
  });
});

<script setup lang="ts">
import { testOpenAIConnection } from '@/backends/openaiImages';
import {
  activeOpenAIConn,
  activeOpenAIPreset,
  BUILTIN_OPENAI_PRESETS,
  isBuiltinOpenAIPreset,
  newOpenAIPreset,
  ORIENTATION_LOCKS,
  settings,
} from '@/state/settings';
import Collapsible from '@/components/Collapsible.vue';
import Icon from '@/components/Icon.vue';
import { computed, ref } from 'vue';

/**
 * 「中转站」渠道页:OpenAI Images 兼容的聚合站(POST /v1/images/generations)。
 *
 * 连接三要素(地址 / Key / 模型)以**预设**为唯一真源:上面切预设、下面改的就是那条预设本身,
 * 不存在「面板显示的」与「出图用的」两份值。内置预设只读(随插件版本更新,换 Key 加站点不必
 * 让用户重配),要改就从它派生一条用户预设 —— 同 NAI 画师串库的口径。
 */
const inUse = computed(() => settings.defaultBackend === 'openai');
const active = computed(() => activeOpenAIPreset());
const activeIsBuiltin = computed(() => isBuiltinOpenAIPreset(settings.openai.activePresetId));
const builtins = computed(() => BUILTIN_OPENAI_PRESETS);
const userPresets = computed(() => settings.openai.presets);
/** 只有用户预设可编辑;内置预设是只读模板,要改先「复制为我的预设」。 */
const editing = computed(
  () => settings.openai.presets.find(preset => preset.id === settings.openai.activePresetId) ?? null,
);

/** 内置预设的 Key 只做掩码展示,免得截图/录屏时整串外泄;复制成用户预设后即可见完整值。 */
function maskKey(key: string): string {
  if (!key) return '(未填)';
  if (key.length <= 14) return '•'.repeat(key.length);
  return `${key.slice(0, 10)}…${key.slice(-4)}`;
}

function addPreset(): void {
  const preset = newOpenAIPreset();
  settings.openai.presets.push(preset);
  settings.openai.activePresetId = preset.id;
}

/** 从当前预设派生一条用户预设(内置也能派生),并切过去。 */
function duplicateActive(): void {
  const source = active.value;
  const copy = newOpenAIPreset(`${source.name} 副本`);
  copy.url = source.url;
  copy.key = source.key;
  copy.model = source.model;
  copy.nsfw = source.nsfw;
  settings.openai.presets.push(copy);
  settings.openai.activePresetId = copy.id;
}

function removeEditing(): void {
  const target = editing.value;
  if (!target) return;
  settings.openai.presets.splice(settings.openai.presets.indexOf(target), 1);
  // 删掉的正是当前选中:回落第一条用户预设,没有就回内置第一条
  settings.openai.activePresetId = settings.openai.presets[0]?.id ?? BUILTIN_OPENAI_PRESETS[0].id;
}

const testing = ref(false);

async function onTestConnection(): Promise<void> {
  if (testing.value) return;
  testing.value = true;
  const name = active.value.name;
  try {
    // 测的是当前预设 + 渠道级尺寸,与出图同一份连接
    const result = await testOpenAIConnection(activeOpenAIConn());
    toastr.success(result.message, `中转站连接 · ${name}`);
  } catch (error) {
    toastr.error(error instanceof Error ? error.message : String(error), `中转站连接失败 · ${name}`);
  } finally {
    testing.value = false;
  }
}
</script>

<template>
  <div class="panel">
    <p class="bbi-page-intro">
      OpenAI Images 兼容的聚合中转站(POST /v1/images/generations)。这类站吃自然语言提示词,
      不认 danbooru 短 tag 的权重语法,也不支持负面提示词字段。
    </p>

    <div class="bbi-sections">
      <Collapsible title="预设" :open="true">
        <div class="bbi-field">
          <div class="bbi-field-head">
            <span class="bbi-field-label">当前预设</span>
            <span class="oa-tag" :class="{ 'is-builtin': activeIsBuiltin }">
              {{ activeIsBuiltin ? '内置 · 只读' : '我的预设' }}
            </span>
          </div>
          <select class="bbi-input bbi-select" v-model="settings.openai.activePresetId">
            <optgroup label="内置(只读,随插件更新)">
              <option v-for="preset in builtins" :key="preset.id" :value="preset.id">
                {{ preset.name }}{{ preset.model ? ` — ${preset.model}` : '' }}
              </option>
            </optgroup>
            <optgroup v-if="userPresets.length" label="我的预设">
              <option v-for="preset in userPresets" :key="preset.id" :value="preset.id">
                {{ preset.name }}{{ preset.model ? ` — ${preset.model}` : '' }}
              </option>
            </optgroup>
          </select>
          <p class="bbi-field-hint">
            切预设即整套切换站点地址、API Key 与模型名;横竖尺寸与画幅锁留在下面「画面」里,
            不随预设走(实测这类站普遍不严格遵守尺寸)。
          </p>
        </div>

        <!-- 内置预设:只读展示 + 派生入口 -->
        <template v-if="activeIsBuiltin">
          <div class="bbi-field">
            <div class="bbi-field-head"><span class="bbi-field-label">接口地址</span></div>
            <input class="bbi-input" type="text" :value="active.url" readonly />
          </div>
          <div class="bbi-field">
            <div class="bbi-field-head"><span class="bbi-field-label">API Key</span></div>
            <input class="bbi-input" type="text" :value="maskKey(active.key)" readonly />
          </div>
          <div class="bbi-field">
            <div class="bbi-field-head"><span class="bbi-field-label">模型名</span></div>
            <input class="bbi-input" type="text" :value="active.model" readonly />
          </div>
          <div class="bbi-field">
            <div class="bbi-field-head"><span class="bbi-field-label">NSFW</span></div>
            <input
              class="bbi-input"
              type="text"
              :value="active.nsfw ? '开 —— 请求会带上 nsfw=true' : '关 —— 不发送该参数'"
              readonly
            />
          </div>
          <p class="bbi-field-hint">
            内置预设随插件版本更新、不可编辑。要改 Key 或站点,复制一份再改。
          </p>
        </template>

        <!-- 用户预设:可编辑 -->
        <template v-else-if="editing">
          <div class="bbi-field">
            <div class="bbi-field-head"><span class="bbi-field-label">预设名称</span></div>
            <input class="bbi-input" type="text" v-model="editing.name" placeholder="如:主力站" spellcheck="false" />
          </div>
          <div class="bbi-field">
            <div class="bbi-field-head"><span class="bbi-field-label">接口地址</span></div>
            <input
              class="bbi-input"
              type="text"
              v-model="editing.url"
              placeholder="https://你的中转站域名"
              spellcheck="false"
            />
            <p class="bbi-field-hint">
              填站点根地址即可(自动补 /v1/images/generations);写到 /v1 或写全整条端点也认。
            </p>
          </div>
          <div class="bbi-field">
            <div class="bbi-field-head"><span class="bbi-field-label">API Key</span></div>
            <input class="bbi-input" type="text" v-model="editing.key" placeholder="sk-..." spellcheck="false" />
          </div>
          <div class="bbi-field">
            <div class="bbi-field-head"><span class="bbi-field-label">模型名</span></div>
            <input class="bbi-input" type="text" v-model="editing.model" placeholder="如 image-2" spellcheck="false" />
          </div>
          <label class="bbi-switch-row">
            <span class="bbi-field-label">
              NSFW
              <small class="oa-sub">开启后请求带上 nsfw=true</small>
            </span>
            <input v-model="editing.nsfw" type="checkbox" class="bbi-checkbox" />
          </label>
          <p class="bbi-field-hint">
            只有 pipi 智绘的 <b>image-2(Grok)</b> 支持这个开关(其说明:仅 1K 纯文生图支持)。
            它是非标准参数,别的站不认——实测 NexaVlinks 会直接忽略,但严格的站可能报 400,
            所以默认关,只给需要的那条预设开。
          </p>
        </template>

        <div class="oa-actions">
          <button class="bbi-btn bbi-btn-sm" type="button" title="新建一条空预设" @click="addPreset">
            <Icon name="plus" :size="12" />
            新建
          </button>
          <button
            class="bbi-btn bbi-btn-sm"
            type="button"
            title="从当前预设派生一条可编辑的副本"
            @click="duplicateActive"
          >
            <Icon name="copy" :size="12" />
            复制为我的预设
          </button>
          <button
            v-if="editing"
            class="bbi-btn bbi-btn-sm"
            type="button"
            title="删除这条用户预设(内置预设不可删)"
            @click="removeEditing"
          >
            <Icon name="trash" :size="12" />
            删除
          </button>
        </div>

        <div class="oa-actions">
          <button
            class="bbi-btn bbi-btn-sm"
            type="button"
            :disabled="testing"
            title="只校验地址与 Key，不会真的出图"
            @click="onTestConnection"
          >
            <Icon name="plug" :size="13" />
            {{ testing ? '连接中…' : '测试连接' }}
          </button>
          <span v-if="inUse" class="oa-inuse"><Icon name="check" :size="13" /> 正在用中转站出图</span>
          <button
            v-else
            class="bbi-btn bbi-btn-sm bbi-btn-primary"
            type="button"
            title="把出图渠道切到中转站"
            @click="settings.defaultBackend = 'openai'"
          >
            用中转站出图
          </button>
        </div>
      </Collapsible>

      <Collapsible title="画面" :open="false">
        <div class="oa-row">
          <span class="oa-label">画幅方向</span>
          <div
            class="bbi-segmented seg-sm"
            role="radiogroup"
            aria-label="画幅方向"
            title="正文里已记下的方向不会被改写,改回「自动」即恢复"
          >
            <button
              v-for="opt in ORIENTATION_LOCKS"
              :key="opt.value"
              class="bbi-seg"
              :class="{ 'is-on': settings.openai.orientationLock === opt.value }"
              type="button"
              role="radio"
              :aria-checked="settings.openai.orientationLock === opt.value"
              @click="settings.openai.orientationLock = opt.value"
            >
              {{ opt.label }}
            </button>
          </div>
        </div>
        <label class="oa-row">
          <span class="oa-label">竖屏尺寸</span>
          <input
            class="bbi-input oa-short"
            type="text"
            v-model="settings.openai.portraitSize"
            placeholder="832×1216"
            spellcheck="false"
          />
        </label>
        <label class="oa-row">
          <span class="oa-label">横屏尺寸</span>
          <input
            class="bbi-input oa-short"
            type="text"
            v-model="settings.openai.landscapeSize"
            placeholder="1216×832"
            spellcheck="false"
          />
        </label>
        <p class="bbi-field-hint">
          「自动」由 AI 按画面定横竖;锁定后每张都按该方向出。注意这类站普遍不严格遵守尺寸
          (实测 image-1 请求 1024×1024 实际回 1254×1254),这里只能算建议值。
        </p>
      </Collapsible>
    </div>
  </div>
</template>

<style scoped>
/* 行内小号分段开关:默认 .bbi-seg 是页级尺寸,放进这一行里太胖(同 ComfyUIPanel 的口径) */
.seg-sm {
  flex: none;
  gap: 2px;
  padding: 3px;
  border-radius: var(--bbi-radius-sm);
}
.seg-sm .bbi-seg {
  padding: 4px 12px;
  font-size: 12.5px;
  border-radius: 6px;
}
.oa-sub {
  display: block;
  font-size: 11.5px;
  opacity: 0.65;
  font-weight: 400;
}
.oa-tag {
  margin-left: auto;
  font-size: 11.5px;
  opacity: 0.7;
}
.oa-tag.is-builtin {
  opacity: 0.55;
}
.oa-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  flex-wrap: wrap;
  padding-top: 6px;
}
.oa-inuse {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  opacity: 0.75;
}
.oa-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 5px 0;
}
.oa-label {
  flex: 0 0 auto;
  font-size: 13px;
}
.oa-short {
  width: 132px;
  flex: 0 0 auto;
  text-align: center;
}
</style>

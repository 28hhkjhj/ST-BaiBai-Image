<script setup lang="ts">
import { testOpenAIConnection } from '@/backends/openaiImages';
import { ORIENTATION_LOCKS, settings } from '@/state/settings';
import Collapsible from '@/components/Collapsible.vue';
import Icon from '@/components/Icon.vue';
import { computed, ref } from 'vue';

/**
 * 「中转站」渠道页:OpenAI Images 兼容的聚合站(POST /v1/images/generations)。
 *
 * 地址与 Key 出厂即内置(见 settings.ts 的 openaiDefaults),所以这一页正常情况
 * 什么都不用填——打开就能用,只在换站/换模型时才动。
 * 与 NAI/ComfyUI 面板同款:「测试连接」只验证地址与 Key,不真的出一张图。
 */
const inUse = computed(() => settings.defaultBackend === 'openai');
const testing = ref(false);

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function onTestConnection(): Promise<void> {
  if (testing.value) return;
  testing.value = true;
  try {
    const result = await testOpenAIConnection(settings.openai);
    toastr.success(result.message, '中转站连接');
  } catch (error) {
    toastr.error(errorMessage(error), '中转站连接失败');
  } finally {
    testing.value = false;
  }
}
</script>

<template>
  <div class="panel">
    <p class="bbi-page-intro">
      OpenAI Images 兼容的聚合中转站(POST /v1/images/generations)。这类站吃自然语言提示词,
      不认 danbooru 短 tag 的权重语法,也不支持负面提示词字段——所以它更适合「把画面描述写成一句话」。
    </p>

    <div class="bbi-sections">
      <Collapsible title="配置" :open="true">
        <div class="bbi-field">
          <div class="bbi-field-head">
            <span class="bbi-field-label">接口地址</span>
          </div>
          <input
            class="bbi-input"
            type="text"
            v-model="settings.openai.url"
            placeholder="https://你的中转站域名"
            spellcheck="false"
          />
          <p class="bbi-field-hint">
            填站点根地址即可(自动补 /v1/images/generations);已经写到 /v1 或写全整条端点也认。
          </p>
        </div>

        <div class="bbi-field">
          <div class="bbi-field-head">
            <span class="bbi-field-label">API Key</span>
          </div>
          <input
            class="bbi-input"
            type="text"
            v-model="settings.openai.key"
            placeholder="sk-..."
            spellcheck="false"
          />
          <p class="bbi-field-hint">随本渠道保存;留空即视为未配置。</p>
        </div>

        <div class="bbi-field">
          <div class="bbi-field-head">
            <span class="bbi-field-label">模型名</span>
          </div>
          <input
            class="bbi-input"
            type="text"
            v-model="settings.openai.model"
            placeholder="gpt-image-2.6-flare"
            spellcheck="false"
          />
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

      <Collapsible title="画面" :open="true">
        <div class="oa-row">
          <span class="oa-label">画幅方向</span>
          <div class="bbi-segmented seg-sm" role="radiogroup" aria-label="画幅方向"
            title="正文里已记下的方向不会被改写,改回「自动」即恢复">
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
          「自动」由 AI 按画面定横竖;锁定后每张都按该方向出。实测这类站接受任意尺寸
          (832×1216 会原样生效),不必凑成方图。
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
.oa-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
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

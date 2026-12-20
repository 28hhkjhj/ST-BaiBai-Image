import { ref } from 'vue';

import { requestLatestFloorTags } from '@/autoTag/runner';

/**
 * 手动重试「最近一层 AI 剧情楼」的 tag。
 *
 * 自动 tag 失败后,用户不必回主对话重新生成:失败通知可点击重试,设置页与插件题首
 * 也各有一个入口。几个入口共用同一份在途状态,连点只发一次请求。
 */
export const retryingLatestTag = ref(false);

export async function retryLatestTag(): Promise<void> {
  if (retryingLatestTag.value) return;
  retryingLatestTag.value = true;
  try {
    await requestLatestFloorTags();
  } finally {
    retryingLatestTag.value = false;
  }
}

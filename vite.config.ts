import vue from '@vitejs/plugin-vue';
import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vite';

// 浏览器从 /scripts/extensions/third-party/ST-BaiBai-Image/dist/index.js 加载,
// 想 import 宿主 ST 的模块时需要算出从 dist/ 回到 ST public/ 根的相对路径。
// `@sillytavern/scripts/xxx` -> `../../../../../scripts/xxx.js`,并标为 external,
// 这样 ST 自身的代码不会被打进我们的包里,运行时浏览器直接走相对路径。
const relative_sillytavern_path = path.relative(
  path.join(__dirname, 'dist'),
  __dirname.substring(0, __dirname.lastIndexOf('public') + 'public'.length),
);

// ST 已在全局挂载的第三方库,映射到全局变量,避免重复打包。
const globals: Record<string, string> = {
  jquery: '$',
  lodash: '_',
  toastr: 'toastr',
};

const package_json = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8')) as {
  version?: string;
};
const package_version = String(package_json.version ?? '');

export default defineConfig(({ mode }) => ({
  define: {
    __BBI_VERSION__: JSON.stringify(package_version),
  },

  plugins: [
    vue(),
    {
      // brotli 解码器的 wasm 以**固定文件名**随 dist 产出。
      // 运行时按 `new URL('./brotli_dec_wasm_bg.wasm', import.meta.url)` 取,与 index.css 同一纪律:
      // 不依赖 Vite 的资产 URL 重写(默认 base 会产出 `/assets/...` 这种绝对路径,在 ST 的
      // /scripts/extensions/third-party/<插件>/dist/ 部署下必然 404)。
      name: 'copy-brotli-wasm',
      // 只在 build 时挂:vitest 跑在 serve 模式下,emitFile 在那里不被支持(会打警告)
      apply: 'build',
      buildStart() {
        const wasm = fs.readFileSync(
          path.join(__dirname, 'node_modules/brotli-dec-wasm/pkg/brotli_dec_wasm_bg.wasm'),
        );
        this.emitFile({ type: 'asset', fileName: 'brotli_dec_wasm_bg.wasm', source: wasm });
      },
      generateBundle(_options, bundle) {
        // 依赖内部还留着一条 `new URL('brotli_dec_wasm_bg.wasm', import.meta.url)` 回退引用,
        // Vite 会因此再产出一份副本(名字去重成 brotli_dec_wasm_bg2.wasm,引用被改写成绝对的
        // /brotli_dec_wasm_bg2.wasm)。我们始终显式传 module_or_path,那条回退是死代码 —— 删掉,
        // 免得 dist 和安装包里白背 204 KB。
        for (const fileName of Object.keys(bundle)) {
          if (/brotli_dec_wasm_bg\d+\.wasm$/.test(fileName)) delete bundle[fileName];
        }
      },
    },
    {
      name: 'sillytavern-resolver',
      enforce: 'pre',
      resolveId(id) {
        if (id.startsWith('@sillytavern/')) {
          return {
            id:
              path
                .join(relative_sillytavern_path, id.replace('@sillytavern/', ''))
                .replaceAll('\\', '/') + '.js',
            external: true,
          };
        }
        if (id in globals) {
          return { id, external: true };
        }
      },
    },
  ],

  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },

  build: {
    rollupOptions: {
      input: 'src/index.ts',
      output: {
        format: 'es',
        entryFileNames: '[name].js',
        chunkFileNames: '[name].[hash].chunk.js',
        assetFileNames: '[name].[ext]',
        globals,
      },
      external: id => id in globals,
    },
    outDir: 'dist',
    emptyOutDir: false,
    sourcemap: mode === 'production' ? true : 'inline',
    minify: mode === 'production',
    target: 'esnext',
  },
}));

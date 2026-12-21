import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import JavaScriptObfuscator from 'javascript-obfuscator';

function ksbObfuscatorPlugin(): Plugin {
  return {
    name: 'ksb-js-obfuscator',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      for (const [fileName, asset] of Object.entries(bundle)) {
        if (asset.type !== 'chunk' || !fileName.endsWith('.js')) continue;
        // 跳过第三方库 vendor chunk 与 service worker，仅对自研业务代码做轻量高稳混淆
        if (fileName.includes('vendor') || fileName.includes('sw')) continue;

        // 先将反调试标记还原为真实 debugger 语句（保留在 try 块内，不会被压缩消除）
        const sourceWithDebugger = asset.code.replace(
          /globalThis\.__KSB_DBG_MARKER__\s*=\s*1/g,
          'debugger'
        );

        const obfuscated = JavaScriptObfuscator.obfuscate(sourceWithDebugger, {
          compact: true,
          identifierNamesGenerator: 'hexadecimal',
          renameGlobals: false,
          stringArray: true,
          stringArrayEncoding: ['base64'],
          stringArrayThreshold: 0.65,
          stringArrayRotate: true,
          stringArrayShuffle: true,
          splitStrings: true,
          splitStringsChunkLength: 12,
          controlFlowFlattening: false,
          deadCodeInjection: false,
          unicodeEscapeSequence: false,
        });
        asset.code = obfuscated.getObfuscatedCode();
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), ksbObfuscatorPlugin()],
  publicDir: 'public',
  build: {
    outDir: 'dist/client',
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (
            id.includes('node_modules/react/') ||
            id.includes('node_modules/react-dom/') ||
            id.includes('node_modules/react-router-dom/') ||
            id.includes('node_modules/lucide-react/')
          ) {
            return 'vendor';
          }
          return undefined;
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3000',
        changeOrigin: true,
      },
    },
  },
});

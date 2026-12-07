import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [{
    name: 'matrix-sdk-license',
    apply: 'build',
    generateBundle() {
      this.emitFile({type: 'asset', fileName: 'assets/matrix-sdk-crypto-wasm-LICENSE.txt',
        source: readFileSync(new URL('./node_modules/@matrix-org/matrix-sdk-crypto-wasm/LICENSE', import.meta.url))});
    },
  }],
});

// Bundles src/ into one ES5 script for Nakama's JS runtime.
// Based on Heroic Labs' "Bundling with Rollup" setup:
// https://heroiclabs.com/docs/nakama/server-framework/typescript-runtime/#bundling-with-rollup
// Babel is omitted because the module has no npm dependencies; scripts/check-bundle.js
// fails the build if anything other than ES5 reaches the output.
import typescript from '@rollup/plugin-typescript';
import json from '@rollup/plugin-json';

export default {
  input: 'src/main.ts',
  output: {
    file: 'build/index.js',
    // No exports in main.ts, so this emits a plain script with top-level functions.
    format: 'es',
  },
  plugins: [json(), typescript({ tsconfig: './tsconfig.json' })],
};

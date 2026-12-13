import js from '@eslint/js';

const nodeGlobals = {
  process: 'readonly',
  console: 'readonly',
  Buffer: 'readonly',
  __dirname: 'readonly',
  __filename: 'readonly',
  URL: 'readonly',
  URLSearchParams: 'readonly',
  TextEncoder: 'readonly',
  TextDecoder: 'readonly',
  setTimeout: 'readonly',
  clearTimeout: 'readonly',
  setInterval: 'readonly',
  clearInterval: 'readonly',
  setImmediate: 'readonly',
  queueMicrotask: 'readonly',
  fetch: 'readonly',
  AbortSignal: 'readonly',
  AbortController: 'readonly',
};

export default [
  js.configs.recommended,

  {
    ignores: ['node_modules/**', '.worktrees/**', '.deps/**'],
  },

  // Everything under package.json's "type": "module" scope, plus explicit
  // .mjs files anywhere: ESM, Node globals.
  {
    files: ['**/*.js', '**/*.mjs'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: nodeGlobals,
    },
  },

  {
    rules: {
      // This codebase deliberately favors terse one-off names in short
      // callbacks and destructures (record.state, err), which
      // no-unused-vars already covers; the base recommended set is enough
      // without adding style opinions this project hasn't asked for.
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      // "best effort, ignore the failure" catch blocks are a deliberate,
      // repeated idiom here (cleanup, chmod, port/token probing) — the
      // option exists precisely so this doesn't need a placeholder comment
      // at every call site.
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },
];

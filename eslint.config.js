import js from '@eslint/js'
import ts from 'typescript-eslint'

export default ts.config(
  {
    ignores: ['dist', 'node_modules', 'runs', 'test/fixtures/studio-extension', 'scripts'],
  },
  js.configs.recommended,
  ...ts.configs.strict,
  {
    files: ['src/panel/assets/*.js'],
    languageOptions: {
      globals: Object.fromEntries(
        [
          'addEventListener',
          'document',
          'EventSource',
          'fetch',
          'FileReader',
          'location',
          'scrollTo',
          'sessionStorage',
          'setTimeout',
          'structuredClone',
          'URL',
          'window',
        ].map(name => [name, 'readonly']),
      ),
    },
  },
  { rules: { '@typescript-eslint/no-non-null-assertion': 'off', 'no-control-regex': 'off' } },
)

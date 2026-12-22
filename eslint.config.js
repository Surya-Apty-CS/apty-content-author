import js from '@eslint/js'
import ts from 'typescript-eslint'

export default ts.config(
  {
    ignores: [
      'dist',
      'node_modules',
      'runs',
      'test/fixtures/studio-extension',
      'scripts',
      'src/panel/assets',
    ],
  },
  js.configs.recommended,
  ...ts.configs.strict,
  { rules: { '@typescript-eslint/no-non-null-assertion': 'off', 'no-control-regex': 'off' } },
)

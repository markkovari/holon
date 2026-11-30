import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      globals: globals.browser,
    },
    rules: {
      // The screens poll and subscribe from effects: setState after a fetch is the point.
      'react-hooks/set-state-in-effect': 'off',
    },
  },
  {
    // Helpers and hooks live beside their components; hot reload of them is not worth a file each.
    files: ['src/lib/**', 'src/components/ui/**'],
    rules: { 'react-refresh/only-export-components': 'off' },
  },
])

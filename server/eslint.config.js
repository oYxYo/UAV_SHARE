const js = require('@eslint/js');
const { defineConfig } = require('eslint/config');

module.exports = defineConfig([
  {
    ignores: [
      'node_modules/**',
      'logs/**',
      'public/**',
      'pointcloud/**',
      'data/**',
    ],
  },
  {
    files: ['**/*.js'],
    ...js.configs.recommended,
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
    },
    rules: {
      // Server project uses structured runtime logs deliberately.
      'no-console': 'off',
      // Keep non-blocking at first; tighten later incrementally.
      'no-unused-vars': [
        'warn',
        {
          argsIgnorePattern: '^_|^req$',
          varsIgnorePattern: '^_',
          caughtErrors: 'none',
        },
      ],
    },
  },
]);

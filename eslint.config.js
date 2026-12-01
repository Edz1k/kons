// @ts-check
import antfu from '@antfu/eslint-config'

export default antfu(
  {
    formatters: true,
    pnpm: true,
  },
  {
    // расширения Directus живут вне pnpm-воркспейса и ставят зависимости сами (npm), каталог им не нужен
    files: ['directus/extensions/**/package.json'],
    rules: { 'pnpm/json-enforce-catalog': 'off' },
  },
)

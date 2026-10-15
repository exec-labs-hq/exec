import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

const source = (path: string) => fileURLToPath(new URL(path, import.meta.url))
const packages = ['scene-graph', 'core', 'kiwi', 'fig', 'pen', 'design-jsx', 'dom-css', 'emit', 'input']
export default defineConfig({
  root: source('./'),
  publicDir: source('../../core/assets'),
  resolve: {
    alias: packages.flatMap(name => [
      {find: new RegExp(`^#${name}/(.+)$`), replacement: source(`../../${name}/src/$1`)},
      {find: new RegExp(`^@exec-studio/${name}$`), replacement: source(`../../${name}/src/index.ts`)},
      {find: new RegExp(`^@exec-studio/${name}/(.+)$`), replacement: source(`../../${name}/src/$1`)}
    ])
  },
  server: {host: '127.0.0.1', port: 5187, strictPort: true, fs: {allow: [source('../../../../..')]}},
  build: {outDir: source('../node_modules/.cache/dev-harness'), emptyOutDir: true}
})

// Vercel: put the built demo where Vercel looks for it, `<Root Directory>/dist`, whatever the
// project's Root Directory is (repo root or `website/`). Usage: node scripts/vercel-output.js <dir>
// where <dir> is the directory Vercel runs the build in (defaults to the current directory).
import { cpSync, existsSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const src = join(root, 'website', 'dist')
const dest = resolve(process.argv[2] ?? process.cwd(), 'dist')

if (!existsSync(join(src, 'index.html'))) {
  console.error(`vercel-output: no build found in ${src}`)
  process.exit(1)
}
if (src === dest) {
  console.log(`vercel-output: demo already in ${dest}`)
} else {
  rmSync(dest, { recursive: true, force: true })
  cpSync(src, dest, { recursive: true })
  console.log(`vercel-output: copied ${src} -> ${dest}`)
}

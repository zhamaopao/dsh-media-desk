// 客户端接线：用到的版本 API 必须真的 import 进来。
// esbuild 不会对未定义变量报错（它按全局变量处理），少了 import 只会在渲染时 ReferenceError。
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import test from 'node:test'

const DIR = new URL('../client/', import.meta.url)

for (const file of readdirSync(DIR)) {
  if (!file.endsWith('.jsx')) continue
  const source = readFileSync(new URL(file, DIR), 'utf8')
  const imported = /import\s*\{([^}]*)\}\s*from\s*'\.\/version\.js'/.exec(source)?.[1] ?? ''
  for (const name of ['useVersionInfo', 'updateUrl']) {
    if (!source.includes(`${name}(`)) continue
    test(`${file}：用 ${name}() 之前先从 ./version.js import`, () => {
      assert.ok(imported.includes(name), `${file} 用了 ${name}()，却没从 ./version.js import`)
    })
  }
}

// ===== T03 小红书文章渲染管线 =====
// util.js 依赖 react（宿主 external），node --test 下用 esbuild alias 桩打成独立 bundle 再测。
// bundle 产物在系统临时目录（不进仓库）——他人 checkout 直接 npm test 也能跑。
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const esbuild = require_('esbuild')
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'md-util-')), 'util-bundle.mjs')
esbuild.buildSync({
  entryPoints: [fileURLToPath(new URL('../client/util.js', import.meta.url))],
  bundle: true, format: 'esm',
  outfile: BUNDLE,
  alias: { react: fileURLToPath(new URL('./react-stub.js', import.meta.url)) },
  logLevel: 'error',
})

const { renderXhsArticle, XHS_EMOJI } = await import(pathToFileURL(BUNDLE).href)

test('T03 renderXhsArticle：表情占位符替换为行内小图', () => {
  const html = renderXhsArticle('[啤酒R] 贝尔黑文 | 暗港夜巡')
  assert.ok(html.includes('class="md-xhs-emoji"'))
  assert.ok(html.includes(XHS_EMOJI.啤酒))
  assert.ok(html.includes('alt="[啤酒R]"'))
})

test('T03 renderXhsArticle：未收录占位符保持原文本', () => {
  const html = renderXhsArticle('第三名 [三R] 记录')
  assert.ok(html.includes('[三R]'))
  assert.ok(!html.includes('md-xhs-emoji'))
})

test('T03 renderXhsArticle：话题标记转浅蓝标签', () => {
  const html = renderXhsArticle('#精酿啤酒[话题]# #酒鬼日记[话题]#')
  assert.ok(html.includes('<span class="md-xhs-tag">#精酿啤酒</span>'))
  assert.ok(html.includes('<span class="md-xhs-tag">#酒鬼日记</span>'))
  assert.ok(!html.includes('[话题]'))
})

test('T03 renderXhsArticle：模型输出 HTML 不执行（先转义再替换）', () => {
  const html = renderXhsArticle('<script>alert(1)</script>\n<img src=x onerror=alert(2)>')
  assert.ok(!html.includes('<script>'))
  assert.ok(!html.includes('<img '))
  assert.ok(html.includes('&lt;script&gt;'))
})

test('T03 renderXhsArticle：小节标题与段落结构', () => {
  const html = renderXhsArticle('## 开场\n第一行\n第二行\n\n结尾段')
  assert.ok(html.includes('<h2>开场</h2>'))
  assert.ok(html.includes('第一行<br>第二行'))
  assert.ok(html.includes('<p>结尾段</p>'))
})

test('T03 renderXhsArticle：国旗 emoji 转 twemoji 旗帜图（Windows Chrome 不渲染彩色旗帜）', () => {
  const html = renderXhsArticle('酒鬼日记№.048🇬🇧贝尔黑文')
  assert.ok(html.includes('class="md-xhs-flag"'))
  assert.ok(html.includes('1f1ec-1f1e7')) // 🇬🇧 的 codepoint 文件名
  assert.ok(html.includes('alt="🇬🇧"'))
})

test('T03 renderXhsArticle：引用行转 blockquote', () => {
  const html = renderXhsArticle('> 引用一句\n> 第二行')
  assert.ok(html.includes('<blockquote>引用一句<br>第二行</blockquote>'))
})

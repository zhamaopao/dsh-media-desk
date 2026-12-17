import { EN } from './en/index.js'
import { lang, t } from './i18n.js'
import { PLATFORMS } from '../src/platforms.js'
export { PLATFORMS } from '../src/platforms.js'

// 这些表只放中文原文，显示时再用 t() 翻译
// 空列表的固定引用：useDesk 的选择器返回新数组会触发无限重渲染
export const EMPTY = Object.freeze([])

export const STATUSES = ['idea', 'outline', 'draft', 'ready', 'published']
export const STATUS_LABEL = { idea: '灵感', outline: '大纲', draft: '草稿', ready: '待发布', published: '已发布' }
export const KIND_LABEL = { image: '图片', video: '视频', web: '网页', quote: '金句', note: '笔记' }
const OVERSEAS = new Set(['TikTok', 'Instagram', 'YouTube', 'X'])
/** 下拉框里的平台顺序：英文界面把海外平台放前面。 */
export function platformChoices() {
  return lang() === 'en' ? [...PLATFORMS.filter(p => OVERSEAS.has(p)), ...PLATFORMS.filter(p => !OVERSEAS.has(p))] : PLATFORMS
}
export const STYLE_CATEGORIES = ['科技数码', '旅行探店', 'Vlog 生活', '观点认知', '干货教程', '种草测评', '情感故事', '热点资讯']

export function styleIcon(style) {
  return style?.icon || '✍️'
}
export const PLATFORM_URL = {
  公众号: 'https://mp.weixin.qq.com/', 小红书: 'https://creator.xiaohongshu.com/publish/publish', 抖音: 'https://creator.douyin.com/creator-micro/content/upload',
  快手: 'https://cp.kuaishou.com/', B站: 'https://member.bilibili.com/platform/upload/video/frame', 视频号: 'https://channels.weixin.qq.com/platform/post/create', TikTok: 'https://www.tiktok.com/tiktokstudio/upload', Instagram: 'https://www.instagram.com/', YouTube: 'https://studio.youtube.com/', X: 'https://x.com/compose/post',
}

export function hash(text) {
  let h = 2166136261
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

export function seeded(seed) {
  let s = seed || 1
  return () => {
    s = Math.imul(s ^ (s >>> 15), 2246822507)
    s = Math.imul(s ^ (s >>> 13), 3266489909)
    s ^= s >>> 16
    return (s >>> 0) / 4294967296
  }
}

export const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** 把弹簧响应采样成 CSS linear() 缓动，WAAPI 和 CSS 都能用。 */
export function springEasing(stiffness = 170, damping = 20, mass = 1) {
  const w0 = Math.sqrt(stiffness / mass)
  const zeta = damping / (2 * Math.sqrt(stiffness * mass))
  const wd = w0 * Math.sqrt(Math.max(1 - zeta * zeta, 1e-4))
  const at = t => 1 - Math.exp(-zeta * w0 * t) * (Math.cos(wd * t) + ((zeta * w0) / wd) * Math.sin(wd * t))
  let duration = 0.1
  while (duration < 4 && (Math.abs(at(duration) - 1) > 0.002 || Math.abs(at(duration + 0.05) - 1) > 0.002)) duration += 0.05
  const points = []
  const N = 36
  for (let i = 0; i <= N; i += 1) points.push(Number(at((i / N) * duration).toFixed(4)))
  points[N] = 1
  return { easing: `linear(${points.join(',')})`, duration: Math.round(duration * 1000) }
}

export const SPRING_SOFT = springEasing(120, 16)
export const SPRING_SNAP = springEasing(260, 24)

export function dayKey(date) {
  const d = new Date(date)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function pad(n) {
  return String(n).padStart(2, '0')
}

export function fmtTime(iso) {
  const d = new Date(iso)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export function fmtDate(iso) {
  const d = new Date(iso)
  if (lang() === 'en') return `${MONTHS_SHORT[d.getMonth()]} ${d.getDate()}`
  return `${d.getMonth() + 1}月${d.getDate()}日`
}

export function fmtWhen(iso) {
  if (!iso) return t('未排期')
  return `${fmtDate(iso)} ${fmtTime(iso)}`
}

export function relativeDay(iso) {
  const diff = Math.round((new Date(dayKey(iso)) - new Date(dayKey(new Date()))) / 86400000)
  if (diff === 0) return t('今天')
  if (diff === 1) return t('明天')
  if (diff === 2) return t('后天')
  if (diff === -1) return t('昨天')
  if (diff < 0 && diff > -8) return t('{n}天前', { n: -diff })
  return fmtDate(iso)
}

export function toLocalInput(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function compact(n) {
  if (n === null || n === undefined) return '—'
  if (lang() === 'en') {
    // 英文用 K / M，去掉多余的 .0
    const short = (value, suffix) => `${value.toFixed(value >= 100 ? 0 : 1).replace(/\.0$/, '')}${suffix}`
    if (n >= 999500) return short(n / 1000000, 'M')
    if (n >= 10000) return short(n / 1000, 'K')
    return n.toLocaleString('en-US')
  }
  if (n >= 10000) return `${(n / 10000).toFixed(n >= 100000 ? 0 : 1)}万`
  return n.toLocaleString()
}

/** 数量后面的单位。英文在 n 为 1 时用单数，词典里 key 写成「单位|1」。 */
export function unit(n, zh) {
  if (lang() === 'en' && n === 1 && EN[`${zh}|1`] !== undefined) return EN[`${zh}|1`]
  return t(zh)
}

/** 连续记录天数：今天还没记时，从昨天往回算，不会让今天一早就断掉。 */
/** 灵感墙和邮票只放自己记下的灵感，从账号导入的已发内容不算。 */
export function isIdea(item) {
  return !item.parentId && !item.imported
}

export function computeStreak(items, now = new Date()) {
  const days = new Set(items.filter(isIdea).map(i => dayKey(i.createdAt)))
  const cursor = new Date(now)
  if (!days.has(dayKey(cursor))) cursor.setDate(cursor.getDate() - 1)
  let streak = 0
  while (days.has(dayKey(cursor))) {
    streak += 1
    cursor.setDate(cursor.getDate() - 1)
  }
  return streak
}

/** 成稿之后，卡片显示封面和最终标题。 */
export function displayItem(item) {
  const production = item.production
  if (!production?.title || production.status === 'running') return item
  const src = production.cover?.src
  return { ...item, title: production.title, ...(src ? { kind: 'image', media: { src, w: 3, h: 2 } } : {}) }
}

export function posterOf(item) {
  if (!item.media) return null
  return item.media.poster || (item.kind === 'video' ? null : item.media.src)
}

function escapeHtml(text) {
  return text.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
}

function inline(text) {
  return escapeHtml(text)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
}

/** 草稿预览用的极简 Markdown：先转义，再处理结构，模型输出里的 HTML 不会被执行。 */
export function renderMarkdown(source) {
  const lines = source.split('\n')
  const out = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (/^\s*$/.test(line)) { i += 1; continue }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line)
    if (heading) { out.push(`<h${heading[1].length}>${inline(heading[2])}</h${heading[1].length}>`); i += 1; continue }
    if (/^>\s?/.test(line)) {
      const quote = []
      while (i < lines.length && /^>\s?/.test(lines[i])) { quote.push(inline(lines[i].replace(/^>\s?/, ''))); i += 1 }
      out.push(`<blockquote>${quote.join('<br>')}</blockquote>`)
      continue
    }
    if (/^\|.*\|\s*$/.test(line) && /^\|[\s:|-]+\|\s*$/.test(lines[i + 1] || '')) {
      const cells = row => row.trim().replace(/^\||\|$/g, '').split('|').map(c => inline(c.trim()))
      const head = cells(line)
      i += 2
      const body = []
      while (i < lines.length && /^\|.*\|\s*$/.test(lines[i])) { body.push(cells(lines[i])); i += 1 }
      out.push(`<table><thead><tr>${head.map(c => `<th>${c}</th>`).join('')}</tr></thead><tbody>${body.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`)
      continue
    }
    if (/^\s*([-*·]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\./.test(line)
      const rows = []
      while (i < lines.length && /^\s*([-*·]|\d+\.)\s+/.test(lines[i])) { rows.push(`<li>${inline(lines[i].replace(/^\s*([-*·]|\d+\.)\s+/, ''))}</li>`); i += 1 }
      out.push(ordered ? `<ol>${rows.join('')}</ol>` : `<ul>${rows.join('')}</ul>`)
      continue
    }
    const para = []
    while (i < lines.length && !/^\s*$/.test(lines[i]) && !/^(#{1,4}\s|>|\|)/.test(lines[i]) && !/^\s*([-*·]|\d+\.)\s+/.test(lines[i])) { para.push(inline(lines[i])); i += 1 }
    if (para.length) out.push(`<p>${para.join('<br>')}</p>`)
    else { out.push(`<p>${inline(line)}</p>`); i += 1 }
  }
  return out.join('')
}

/** 正文长度：中文按字数（不算空白），英文按词数，中文字在英文里各算一个。 */
export function textLength(text) {
  if (lang() !== 'en') return text.replace(/\s/g, '').length
  return (text.match(/[\u4e00-\u9fff]|[A-Za-z0-9][A-Za-z0-9'’-]*/g) || []).length
}


// ===== T03 文章卡片小红书样式渲染 =====
// 规格调研见 features/T03-小红书文章样式/README.md（小红书 note-content-emoji 实抓）。
// 表情 = 行内 16px 小图（CDN 实测无防盗链，热链方案 B）；未收录占位符保持原文本不崩溃。
export const XHS_EMOJI = {
  啤酒: 'https://picasso-static.xiaohongshu.com/fe-platform/9e71d86b28f1ba48b58291b53bf6156810fb9377.png',
  放大镜: 'https://picasso-static.xiaohongshu.com/fe-platform/257c99be653d2ccc3f25b7426aa1e5a269e85421.png',
  清单: 'https://picasso-static.xiaohongshu.com/fe-platform/20eab20210e0958b0da33174b7f4606eca92b92b.png',
  探店: 'https://picasso-static.xiaohongshu.com/fe-platform/b9dfa6d9e5cb81b2f0bdd77e14b1841608c03224.png',
  打卡: 'https://picasso-static.xiaohongshu.com/fe-platform/89214fad0c95300ab58a96037fddafa0415d387e.png',
  钱袋: 'https://picasso-static.xiaohongshu.com/fe-platform/026f431acf58d6d2a19963a68dbf70c53359eada.png',
  红书: 'https://picasso-static.xiaohongshu.com/fe-platform/182d040c46942e0ba1c8eeb66bf7047dad751e72.png',
  红色心形: 'https://picasso-static.xiaohongshu.com/fe-platform/d6125900d5de3969a1bb075e23d361c4bd78b0eb.png',
  庆祝: 'https://picasso-static.xiaohongshu.com/fe-platform/51eab29d66493ab028e9a446c6c10fa606e1e412.png',
  笑哭: 'https://picasso-static.xiaohongshu.com/fe-platform/b7c0498189d449e8f22946be494d6bad48eda5ab.png',
}

/** 旗帜 emoji → twemoji 小图 HTML（dangerouslySetInnerHTML 场景共享）。文本须已 escapeHtml。 */
export function flagImgs(escaped) {
  return escaped.replace(/[\u{1F1E6}-\u{1F1FF}]{2}/gu, (flag) => {
    const name = [...flag].map(ch => ch.codePointAt(0).toString(16)).join('-')
    return `<img class="md-xhs-flag" src="${flagUrl(flag)}" alt="${flag}" draggable="false">`
  })
}

/** React 文本节点用：把字符串按旗帜切成 (string | {flag}) 片段数组——旗帜片段由调用方渲染成
 *  <img>（util.js 无 JSX，img 元素在 ui.jsx 的 <FlagText> 里统一产出）。 */
export function flagParts(text) {
  const parts = []
  let last = 0
  const re = /[\u{1F1E6}-\u{1F1FF}]{2}/gu
  for (const m of String(text ?? '').matchAll(re)) {
    if (m.index > last) parts.push(String(text).slice(last, m.index))
    parts.push({ flag: m[0] })
    last = m.index + m[0].length
  }
  if (last < String(text ?? '').length) parts.push(String(text).slice(last))
  return parts
}

/** 旗帜片段的 twemoji URL（与 flagImgs 同源）。 */
export function flagUrl(flag) {
  const name = [...flag].map(ch => ch.codePointAt(0).toString(16)).join('-')
  return `https://cdn.jsdelivr.net/gh/jdecked/twemoji@15.1.0/assets/72x72/${name}.png`
}

/** 小红书正文行内替换：表情占位符 → 小图；话题 #XX[话题]# → 标签。先转义再替换（同 renderMarkdown 安全顺序）。 */
function xhsInline(escaped) {
  return escaped
    .replace(/\[([^\[\]<>&]{1,10})R\]/g, (m, name) => {
      const url = XHS_EMOJI[name]
      return url ? `<img class="md-xhs-emoji" src="${url}" alt="${m}" draggable="false">` : m
    })
    // 国旗旗帜：Windows Chrome 对区域旗帜 emoji 一律渲染成两字母对（小红书页面也不例外，实测截图），
    // 显示成「GB/US」反而歧义——统一替换为 twemoji 旗帜小图（jdecked/twemoji CDN，实测可达）。
    .replace(/[\u{1F1E6}-\u{1F1FF}]{2}/gu, (flag) => {
      const name = [...flag].map(ch => ch.codePointAt(0).toString(16)).join('-')
      return `<img class="md-xhs-flag" src="https://cdn.jsdelivr.net/gh/jdecked/twemoji@15.1.0/assets/72x72/${name}.png" alt="${flag}" draggable="false">`
    })
    .replace(/#([^#\n]{1,30})\[话题\]#/g, '<span class="md-xhs-tag">#$1</span>')
}

/** 文章体裁专用渲染（T03）：小红书笔记观感——纯文本 + 换行保留 + 表情小图 + 话题标签。
 *  保留 ## 小节标题（模型自加的层级，利于阅读）；引用行沿用 blockquote。与 renderMarkdown（脚本体裁）互不影响。 */
export function renderXhsArticle(source) {
  const lines = source.split('\n')
  const out = []
  let i = 0
  while (i < lines.length) {
    if (/^\s*$/.test(lines[i])) { i += 1; continue }
    const heading = /^#{1,4}\s+(.*)$/.exec(lines[i])
    if (heading) { out.push(`<h2>${xhsInline(escapeHtml(heading[1]))}</h2>`); i += 1; continue }
    if (/^>\s?/.test(lines[i])) {
      const quote = []
      while (i < lines.length && /^>\s?/.test(lines[i])) { quote.push(xhsInline(escapeHtml(lines[i].replace(/^>\s?/, '')))); i += 1 }
      out.push(`<blockquote>${quote.join('<br>')}</blockquote>`)
      continue
    }
    const para = []
    while (i < lines.length && !/^\s*$/.test(lines[i]) && !/^#{1,4}\s/.test(lines[i]) && !/^>\s?/.test(lines[i])) { para.push(xhsInline(escapeHtml(lines[i]))); i += 1 }
    if (para.length) out.push(`<p>${para.join('<br>')}</p>`)
    else { out.push(`<p>${xhsInline(escapeHtml(lines[i]))}</p>`); i += 1 }
  }
  return out.join('')
}

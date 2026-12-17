// 侧边对话：一句话改一切。解析和执行都在 Host，这里只负责展示回执。
import React from 'react'
import { clearChat, fetchMentions, openItem, sendChat, setDesk, undo, useDesk } from './desk.js'
import { t, useLang } from './i18n.js'
import { addMention, isComposing, mentionLimit, mentionMessage, mentionOptions, mentionToken, removeMentionToken } from './mentions.js'
import { Icon, IconButton } from './ui.jsx'

// ---- T06 对话 @ 引用 ----
// kind 图标（AtMenu 与预览浮卡共用）：与素材墙 kind- 类同一套语义
const AT_ICONS = { image: '🖼️', video: '🎬', web: '🔗', quote: '💬', note: '📝' }

/** 二级列表用的快照有效性过滤：与 src/ai.js isSnapshotValid 同款字段门槛（client 侧独立实现）。 */
function validSnapshots(item) {
  return (Array.isArray(item?.merges) ? item.merges : []).filter(m => m && typeof m.id === 'string' && typeof m.title === 'string' && typeof m.body === 'string' && typeof m.mergedAt === 'string')
}

/** @ 过滤：query 空格分词，每词命中 title 或 tags 之一（AND）。 */
function atFilter(rows, query) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return rows
  return rows.filter(row => {
    const hay = [row.title.toLowerCase(), ...(row.tags ?? []).map(x => String(x).toLowerCase())]
    return words.every(w => hay.some(h => h.includes(w)))
  })
}

const SUGGESTIONS = [
  '记一下：地铁广告牌那句「慢一点也算到达」可以当开头',
  '接下来有什么排期？',
  '以后标题都不要超过 20 个字',
  '把今天最好的灵感一键成稿',
]

function Receipt({ receipt }) {
  const clickable = receipt.kind === 'item' && receipt.target
  const Tag = clickable ? 'button' : 'div'
  return (
    <Tag type={clickable ? 'button' : undefined} className="md-receipt" onClick={clickable ? () => openItem(receipt.target) : undefined}>
      <span className="md-receipt-check"><Icon name="check" size={11} stroke={2.2} /></span>
      <span>{receipt.text}</span>
    </Tag>
  )
}

/** T06 追加拍板（2026-12-15，用户实测第 2 轮修订）：@token 显示文本 = 标题第一行截到第一个空白 → 超 24 字符再截 → 有内容被藏掉补「…」。
 * 显示 token 保证不含空白：镜像高亮/整块删/裸 @ chip 兜底正则全长命中，「@ 内容必须全蓝」不再依赖 mention 登记时机。
 * 数据结构不变：mention 仍存全量 title，显示处处用 shortTitle 现算——旧消息 chip 自动统一，host 注入不受影响。
 * 融合（2.9.0）：上游选择式引用持久化形状是 {id,label,trigger}（无 title），这里 label 兜底当 title 用。 */
const AT_DISPLAY_MAX = 24
function shortTitle(title) {
  const line = (String(title ?? '').split(/\r?\n/)[0] ?? '').trim()
  const head = line.split(/\s/)[0] ?? line
  const shown = head.length > AT_DISPLAY_MAX ? head.slice(0, AT_DISPLAY_MAX) : head
  return shown.length < line.length ? `${shown}…` : shown
}

/** user 气泡渲染：先转义再按 mentions 把 @token 替换成 chip（T06；无命中的裸 @ 保持普通文本）。 */
function renderAtText(message) {
  const esc = String(message.text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  // token 匹配（用户实测第 2 轮定稿）：显示 token = shortTitle（不含空白，超长末尾带「…」）。
  // ① 新消息正文就是 shortTitle——直接命中；② 旧消息是全量 title 或更早的无省略号截断——逐一试三种形态；
  // ③ 都不命中交给裸 @ 兜底（token 无空白，兜底正则全长命中，保证「@ 内容必须全蓝」无死角）
  const mentions = (Array.isArray(message.mentions) ? message.mentions : [])
    .filter(m => m && typeof (m.title ?? m.label) === 'string')
    .map(m => {
      const title = m.title ?? m.label
      const display = shortTitle(title)
      const legacy = display.replace(/…$/, '')   // 第一轮截断无省略号，历史消息兼容
      const token = esc.includes(`@${title}`) ? title : (esc.includes(`@${display}`) ? display : (esc.includes(`@${legacy}`) ? legacy : null))
      return { ...m, title, token }
    })
    .filter(m => m.token)
  const known = new Set(mentions.map(m => m.token))
  // 裸 @ 兜底（用户追加拍板：历史/未登记的 @ 也统一超链接样式）：
  // 显示 token 与裸 @ 段都不含空白，「@ 到下一个空白」正则全长命中——金句长文本不再裸奔，也不会断色
  const covered = mentions.flatMap(m => {
    const spans = []
    let from = 0
    for (;;) {
      const at = esc.indexOf(`@${m.token}`, from)
      if (at < 0) break
      spans.push([at, at + m.token.length + 1])
      from = at + 1
    }
    return spans
  })
  const inCovered = pos => covered.some(([a, b]) => pos >= a && pos < b)
  const bare = []
  for (const m of esc.matchAll(/@([^\s@]{1,60})/g)) {
    if (!inCovered(m.index)) bare.push(m[1])
  }
  const all = [...mentions.map(m => m.token), ...bare.filter(t => !known.has(t))]
  if (!all.length) return esc
  let html = esc
  // 长 token 先替换：A 是 B 的前缀时（「夜巡」「夜巡酒保」），短先行会吃掉长 mention 的 @token（审查 Finding 1）
  // chip 结构对齐 DSH 官方 .reference：inline 外壳 + .k 记号 + .lb 内层截断——基线天然对齐（用户实测：inline-block 基线错 6px）
  // chip 文案统一 = shortTitle（≤24 字符 + 超长补「…」），输入框与消息流完全一致（用户实测第 2 轮拍板）：
  // 旧消息正文里是全量 title 或无省略号截断，token 命中后 chip 重算 shortTitle 统一显示；
  // 悬浮反查按 data-at 存的全量 title（截断显示查不到全标题）
  for (const token of [...new Set(all)].sort((a, b) => b.length - a.length)) {
    const safe = token.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    const full = mentions.find(m => m.token === token)?.title ?? token
    const label = shortTitle(full).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    const fullAttr = full.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    html = html.split(`@${safe}`).join(`<span class="md-at-chip" data-at="${fullAttr}"><span class="k"><i>@</i></span><span class="lb">${label}</span></span>`)
  }
  return html
}

function Message({ message, canUndoThis, onPreview }) {
  if (message.role === 'user') {
    // chip 悬浮预览：按 chip 文本反查（已登记 mention 按 id 精确查；裸 @ 按 title 兜底查）。
    // 用 mouseover/mouseout 委托（非 enter/leave）：从气泡正文滑入 chip 不重发 enter，会漏弹/滞留（审查 Major 1）
    const hasChip = renderAtText(message).includes('md-at-chip')
    const mentionOf = (chipTitle) => {
      const known = (Array.isArray(message.mentions) ? message.mentions : []).find(m => m?.title === chipTitle)
      if (known) return onPreview?.lookup(known)
      const byTitle = onPreview?.lookupByTitle?.(chipTitle)
      return byTitle ?? null
    }
    return (
      <div
        className="md-msg is-user"
        dangerouslySetInnerHTML={{ __html: renderAtText(message) }}
        onMouseOver={hasChip ? (e) => {
          const chip = e.target.closest?.('.md-at-chip')
          if (!chip) return
          const row = mentionOf(chip.dataset.at || chip.textContent.replace(/^@/, ''))
          if (row) onPreview.show(row, chip.getBoundingClientRect())
        } : undefined}
        onMouseOut={hasChip ? (e) => {
          // relatedTarget 仍在本 chip 内（chip 内部子元素间移动）不收
          if (e.target.closest?.('.md-at-chip') && !e.relatedTarget?.closest?.('.md-at-chip')) onPreview?.hide()
        } : undefined}
      />
    )
  }
  return (
    <div className="md-msg is-bot">
      <p>{message.text}</p>
      {message.receipts?.map((receipt, index) => <Receipt key={index} receipt={receipt} />)}
      {message.errors?.map((error, index) => <p key={index} className="md-msg-error">{error}</p>)}
      {message.notice ? <p className="md-msg-note">{message.notice}</p> : null}
      <footer>
        <span>{message.engine === 'local' ? t('本地规则') : ''}</span>
        {canUndoThis ? <button type="button" onClick={undo}><Icon name="undo" size={12} />{t('撤销')}</button> : null}
      </footer>
    </div>
  )
}

/** @ 联想菜单（T06）：一级全库灵感（当前灵感置顶），Tab 进该灵感素材库。交互基准 = mock-交互稿.html。 */
function AtMenu({ mode, subOf, query, items, focusId, onPick, onBack, onHover, onLeavePreview }) {
  const rows = React.useMemo(() => {
    if (mode === 'sub') {
      const snaps = validSnapshots(subOf).map(m => ({ id: m.id, title: m.title, kind: m.kind, tags: m.tags, body: m.body, media: m.media, meta: t('快照'), isSnapshot: true, hasSub: false }))
      return atFilter(snaps, query)
    }
    const list = [...items]
      .sort((a, b) => (a.id === focusId ? -1 : b.id === focusId ? 1 : Date.parse(b.createdAt) - Date.parse(a.createdAt)))
      .map(i => ({ id: i.id, title: i.title, kind: i.kind, tags: i.tags, body: i.body, media: i.media, isCurrent: i.id === focusId, hasSub: validSnapshots(i).length > 0, isSnapshot: false }))
    return atFilter(list, query)
  }, [mode, subOf, query, items, focusId])
  const hlRef = React.useRef(0)
  hlRef.current = Math.min(hlRef.current, Math.max(0, rows.length - 1))

  return (
    <div className="md-at-menu">
      <div className="md-at-menu-head">
        {mode === 'sub' ? (
          <>
            <button type="button" onClick={onBack}>{t('← 返回')}</button>
            <span>{subOf?.title} · {t('素材库 {n} 条', { n: rows.length })}</span>
          </>
        ) : <span>{t('全部灵感')}</span>}
      </div>
      <div className="md-at-list" onMouseLeave={() => onLeavePreview?.()}>
        {rows.length === 0 ? (
          <div className="md-at-empty">{t('没有匹配「{q}」的灵感', { q: query })}</div>
        ) : rows.map((row, i) => (
          <div
            key={`${row.id}-${i}`}
            className={`md-at-item${i === hlRef.current ? ' is-hl' : ''}`}
            data-at-id={row.id}
            onMouseEnter={e => {
              const list = e.currentTarget.parentElement
              list.querySelectorAll('.md-at-item').forEach((el, j) => el.classList.toggle('is-hl', j === i))
              hlRef.current = i
              // 无内容不弹卡（mock showMenuPop 的 row.preview 门槛）：正文空且无媒体的一级行只高亮
              if (row.isSnapshot || row.body || row.media?.src || row.isCurrent) onHover(row, e.currentTarget.getBoundingClientRect())
              else onHover(null)
            }}
            onClick={() => onPick(row)}
          >
            <span className={`ic${(row.kind === 'image' || row.kind === 'video') && row.media?.src ? ' is-media' : ''}`}>
              {row.kind === 'image' && row.media?.src
                ? <img className="md-media" src={row.media.src} alt="" loading="lazy" referrerPolicy="no-referrer" onError={e => { e.target.parentElement.classList.remove('is-media'); e.target.outerHTML = (row.title?.trim()?.[0] ?? AT_ICONS.image) }} />
                : row.kind === 'video' && row.media?.src
                  ? <img className="md-media" src={row.media.poster || row.media.src} alt="" loading="lazy" referrerPolicy="no-referrer" onError={e => { e.target.parentElement.classList.remove('is-media'); e.target.outerHTML = (row.title?.trim()?.[0] ?? AT_ICONS.video) }} />
                  : (row.title?.trim()?.[0] ?? AT_ICONS.note)}
            </span>
            <span className="tt">{row.title}</span>
            {row.isCurrent ? <span className="pin">{t('当前')}</span> : null}
            <span className="meta">{row.isCurrent ? t('当前灵感') : row.meta ?? AT_LABEL(row.kind)}</span>
            {/* DSH 样式复刻（用户拍板 6）：可进级行右侧常驻 › 箭头；仅悬浮行显示「进入灵感 Tab」胶囊 */}
            {row.hasSub ? (
              <span className="md-at-sub">
                <span className="sub-hint">{t('进入灵感')}</span>
                <span className="sub-tab">Tab</span>
                <span className="sub-arrow">›</span>
              </span>
            ) : <span className="sub-arrow-only">›</span>}
          </div>
        ))}
      </div>
    </div>
  )
}

function AT_LABEL(kind) {
  return kind === 'image' ? t('图片') : kind === 'video' ? t('视频') : kind === 'web' ? t('网页') : kind === 'quote' ? t('引用') : t('笔记')
}

/**
 * @ 引用预览浮卡（T06）：body 层浮卡——菜单滚动容器 overflow 会裁掉行内子元素（mock 踩坑 6）。
 * 定位右弹为主、贴右缘左弹；垂直夹界（全屏防遮挡拍板）；md-card 同源视觉。
 * 消息流单引用 chip 的悬浮预览也走本组件（多引用 chip 不挂——拍板）。
 * 宿主只 external react（无 react-dom）——浮卡是纯 DOM 元素（ChatPanel 手工管理），内容用 innerHTML。
 */
const previewEl = { node: null }   // 模块级单例：body 直挂的浮卡元素

function showPreviewCard(row, anchorRect, hide) {
  if (!previewEl.node) {
    previewEl.node = document.createElement('div')
    previewEl.node.className = 'md-at-pop md-root md-at-pop-root'   // md-root 取回 token 作用域；md-at-pop-root 抵消 .md-root 的 flex/height:100% 布局副作用
    document.body.appendChild(previewEl.node)
  }
  const el = previewEl.node
  const media = row.kind === 'image' || row.kind === 'video'
  // esc 补引号（终审 M2 防御纵深）；video 用 poster（终审 I2：video.src 是视频地址，img 必裂图）
  const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
  const title = esc(row.title)
  const kind = esc(row.meta ?? AT_LABEL(row.kind))
  const src = row.media?.src ? (row.kind === 'video' ? (row.media.poster || null) : row.media.src) : null
  // 素材库卡片同构（用户拍板：直接拿素材库的来用）——媒体区 + note/quote 排版
  el.innerHTML = `${media && src ? `<div class="md-card-media"><img class="md-media" src="${esc(src)}" alt="" onerror="this.outerHTML='<div class=&quot;md-media-fallback&quot;>🖼️</div>'"></div>` : ''}` +
    (row.kind === 'quote'
      ? `<div class="md-card-quote">${esc(row.body || row.title)}</div>`
      : `<div class="md-card-note"><h4>${title}<span class="kind">${kind}</span></h4>${row.body && !media ? `<p>${esc(row.body)}</p>` : ''}</div>`)
  // 媒体区 1:1 裁剪（用户拍板：预览图统一 1:1）
  el.classList.remove('is-no-media')   // 单例复用：先清上一行的标记
  const mediaBox = el.querySelector('.md-card-media')
  if (mediaBox) mediaBox.style.aspectRatio = '1 / 1'
  else el.classList.add('is-no-media')   // 文本类无媒体区时给出满卡背景（问题3：没有背景）
  const w = 236, gap = 10
  const leftFit = anchorRect.right + gap + w <= window.innerWidth - 8
  el.style.display = 'block'
  el.style.left = `${leftFit ? anchorRect.right + gap : anchorRect.left - gap - w}px`
  // 图片异步加载会撑高浮卡：夹界放到 img.onload 后重算一次（问题2 根因）
  el.style.top = `${Math.max(8, Math.min(anchorRect.top - 4, window.innerHeight - el.offsetHeight - 8))}px`
  const img = el.querySelector('img.md-media')
  if (img) img.onload = () => {
    el.style.top = `${Math.max(8, Math.min(anchorRect.top - 4, window.innerHeight - el.offsetHeight - 8))}px`
  }
  el.onmousedown = e => e.stopPropagation()
  el.onmouseleave = hide
}

function hidePreviewCard() {
  if (previewEl.node) previewEl.node.style.display = 'none'
}

/** 对话面板：首页的助手和成稿工作区共用。每条灵感有自己的对话。 */
export function ChatPanel({ itemId, head, top = null, suggestions, placeholder, disabled = false, intro = true, onSend, onCancelQuote, contextQuote, composerRef }) {
  const all = useDesk(s => s.state.chat)
  const chat = React.useMemo(() => all.filter(m => (m.itemId ?? null) === (itemId ?? null)), [all, itemId])
  const hostThinking = useDesk(s => s.thinking)
  const storedQuote = useDesk(s => s.chatQuote)
  const quote = contextQuote === undefined ? storedQuote : contextQuote
  const [sending, setSending] = React.useState(false)
  const thinking = hostThinking || sending
  const sendLock = React.useRef(false)
  const language = useLang()
  const items = useDesk(s => s.state.items)
  const [text, setText] = React.useState('')
  // T06 @ 引用：at = { mode:'root'|'sub', subOf, query, pending:{start,end} } | null
  const [at, setAt] = React.useState(null)
  const [mentions, setMentions] = React.useState([])
  // 这段是粘进来的还是自己打的：粘贴进来的整段素材，里面的链接不用去读
  const pasted = React.useRef(false)
  const [picked, setPicked] = React.useState([])
  const [picker, setPicker] = React.useState(null)
  const [catalog, setCatalog] = React.useState({ contexts: [], commands: [] })
  const [catalogReady, setCatalogReady] = React.useState(false)
  const [loading, setLoading] = React.useState(false)
  const [catalogError, setCatalogError] = React.useState(false)
  const [catalogRetry, setCatalogRetry] = React.useState(0)
  const [notice, setNotice] = React.useState('')
  const scroller = React.useRef(null)
  const input = React.useRef(null)
  const mirror = React.useRef(null)
  const composing = React.useRef(false)
  const selection = React.useRef(null)
  const atClosedAt = React.useRef(0)   // Esc 关闭时刻：抑制 keyup detect 立即重开（审查 Important 2）
  const atOpen = Boolean(at)
  const listId = React.useId()
  const helpId = React.useId()
  const open = Boolean(picker)
  const options = React.useMemo(() => mentionOptions(catalog, picker, picked), [catalog, picker, picked])
  const maxMentions = mentionLimit(catalog)

  React.useEffect(() => {
    if (scroller.current) scroller.current.scrollTo({ top: scroller.current.scrollHeight, behavior: 'smooth' })
  }, [chat.length, thinking])
  React.useLayoutEffect(() => {
    const el = input.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`
  }, [text])
  React.useEffect(() => {
    if (quote && contextQuote === undefined) input.current?.focus()
  }, [quote, contextQuote])

  // ---- T06 @ 引用：检测 / 镜像层 / 键盘仲裁 / 删除节奏（交互逻辑照抄 mock-交互稿.html） ----
  const renderMirror = () => {
    const el = mirror.current
    if (!el) return
    const raw = input.current?.value ?? ''
    let html = raw.replace(/&/g, '&amp;').replace(/</g, '&lt;')
    // 高亮已登记 token（2026-12-15 实测修，第 2 轮定稿）：显示 token = shortTitle（不含空白），
    // 旧通配正则 /@[^\s@]+\s+/ 在空格处断色（@ 后蓝、空格后白）——改为按登记表字面替换（一次合成单遍正则，
    // 不会命中已插入的 <b> 标签内部；长 token 先排防前缀吞并），裸 @ 再用「成型 token」规则兜底（token 无空白，全长命中不断色）
    const tokens = [...new Set(mentions.map(m => shortTitle(m.title ?? m.label)).filter(Boolean))].sort((a, b) => b.length - a.length)
    if (tokens.length) {
      const re = new RegExp(`@(${tokens.map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'g')
      html = html.replace(re, m => `<b>${m}</b>`)
    }
    html = html.replace(/(?<!>)@[^\s@<]+\s+/g, m => `<b>${m}</b>`).replace(/(?<!>)@[^\s@<]+$/g, m => `<b>${m}</b>`)
    el.innerHTML = html + '&#8203;'
    const ta = input.current
    if (ta) {
      const r = ta.getBoundingClientRect()
      const p = el.parentElement.getBoundingClientRect()
      el.style.left = `${r.left - p.left}px`
      el.style.top = `${r.top - p.top}px`
      el.style.width = `${r.width}px`
      el.style.height = `${r.height}px`
    }
  }
  React.useEffect(() => {
    const onResize = () => renderMirror()
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  React.useEffect(() => () => hidePreviewCard(), [])   // 面板卸载收浮卡（终审 M1：悬浮中切视图不滞留 body）

  const detect = () => {
    const ta = input.current
    if (!ta) return
    if (!itemId) { setAt(null); return }   // @ 只在成稿页会话启用（拍板 5）
    if (atClosedAt.current && performance.now() - atClosedAt.current < 350) return   // Esc 刚关：keyup 的 detect 不重开（审查 Important 2）
    const pos = ta.selectionStart
    const m = /(^|\s)@([^\s@]*)$/.exec(ta.value.slice(0, pos))
    if (m) {
      const pending = { start: pos - m[2].length - 1, end: pos }
      setAt(prev => ({ mode: prev?.mode ?? 'root', subOf: prev?.mode === 'sub' ? prev.subOf : null, query: m[2], pending }))
    } else setAt(null)
    renderMirror()
  }

  const pick = (row) => {
    const ta = input.current
    if (!ta || !at?.pending) return
    const { start, end } = at.pending
    // T06 追加拍板（2026-12-15）：正文插入 shortTitle 截断显示（无空白，镜像高亮/整块删/裸 @ 兜底正则全长命中）；
    // mention 仍登记全量 title——host 注入按 id 拿全量标题+正文，不受显示截断影响
    const display = shortTitle(row.title)
    ta.value = `${ta.value.slice(0, start)}@${display}  ${ta.value.slice(end)}`
    const pos = start + display.length + 3
    ta.setSelectionRange(pos, pos)
    setMentions(prev => (prev.some(x => x.id === row.id) ? prev : [...prev, { id: row.id, title: row.title }]))
    setAt(null)
    hidePreviewCard()
    renderMirror()
    ta.focus()
    setText(ta.value)
  }

  const removeMention = (title) => setMentions(prev => prev.filter(x => x.title !== title))

  const onAtKey = (event) => {
    if (!atOpen) return false
    const list = document.querySelector('.md-at-menu .md-at-list')
    const nodes = list ? [...list.querySelectorAll('.md-at-item')] : []
    const hlIndex = nodes.findIndex(n => n.classList.contains('is-hl'))
    if (event.key === 'ArrowDown' && nodes.length) {
      event.preventDefault()
      if (hlIndex >= nodes.length - 1) return true   // 已在最后一行：不下移（用户实测边界）
      const next = hlIndex + 1
      nodes[hlIndex]?.classList.remove('is-hl'); nodes[next]?.classList.add('is-hl')
      nodes[next]?.scrollIntoView({ block: 'nearest' })
      return true
    }
    if (event.key === 'ArrowUp' && nodes.length) {
      event.preventDefault()
      if (hlIndex <= 0) return true   // 已在第一行：不上移（用户实测边界）
      const next = hlIndex - 1
      nodes[hlIndex]?.classList.remove('is-hl'); nodes[next]?.classList.add('is-hl')
      nodes[next]?.scrollIntoView({ block: 'nearest' })
      return true
    }
    if (event.key === 'Tab') {
      event.preventDefault()
      if (at.mode === 'root') {
        const row = rowsAt(hlIndex)
        if (row?.hasSub) setAt({ mode: 'sub', subOf: items.find(i => i.id === row.id), query: '', pending: at.pending })
      }
      return true
    }
    if (event.key === 'Backspace' && at.mode === 'sub') {
      event.preventDefault()
      setAt({ mode: 'root', subOf: null, query: '', pending: at.pending })
      return true
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      const row = rowsAt(hlIndex)
      if (row) pick(row)
      return true
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      if (at.mode === 'sub') {
        // 二级先返回一级（用户实测：Esc 在素材库内应回上一级，不是直接关）
        setAt({ mode: 'root', subOf: null, query: '', pending: at.pending })
      } else {
        atClosedAt.current = performance.now()
        setAt(null)
        hidePreviewCard()
      }
      return true
    }
    return false
  }
  // 点击外部关闭（审查 Important 3）：菜单开着时点 composer 之外任何处收菜单与预览
  React.useEffect(() => {
    if (!atOpen) return
    const close = (e) => {
      if (input.current?.contains(e.target)) return
      if (e.target.closest?.('.md-at-menu') || e.target.closest?.('.md-at-pop')) return
      atClosedAt.current = performance.now()
      setAt(null)
      hidePreviewCard()
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [atOpen])
  // 键盘选中：按当前高亮行 DOM 的 data-id 反查行数据（与 AtMenu 渲染序一致）
  const rowsAt = (index) => {
    const list = document.querySelector('.md-at-menu .md-at-list')
    const node = list?.querySelectorAll('.md-at-item')[index]
    if (!node) return null
    const id = node.dataset.atId
    if (at.mode === 'sub') return validSnapshots(at.subOf).map(m => ({ id: m.id, title: m.title, kind: m.kind, tags: m.tags, meta: t('快照'), isSnapshot: true, hasSub: false })).find(r => r.id === id)
    const sorted = [...items].sort((a, b) => (a.id === itemId ? -1 : b.id === itemId ? 1 : Date.parse(b.createdAt) - Date.parse(a.createdAt)))
    return atFilter(sorted.map(i => ({ id: i.id, title: i.title, kind: i.kind, tags: i.tags, isCurrent: i.id === itemId, hasSub: validSnapshots(i).length > 0, isSnapshot: false })), at.query).find(r => r.id === id)
  }

  React.useEffect(() => {
    if (!open) return
    let alive = true
    const controller = new AbortController()
    setLoading(true)
    setCatalogError(false)
    // 请求可能在浏览器连接池里排队；超时覆盖 fetch 和读取 body，而不永久显示读取中。
    const timeout = setTimeout(() => {
      if (!alive) return
      alive = false
      controller.abort()
      setCatalogError('timeout')
      setLoading(false)
    }, 10000)
    fetchMentions({ signal: controller.signal }).then(data => {
      if (alive) { setCatalog(data); setCatalogReady(true) }
    }).catch(() => {
      if (alive) setCatalogError(true)
    }).finally(() => {
      clearTimeout(timeout)
      if (alive) setLoading(false)
    })
    return () => { alive = false; clearTimeout(timeout); controller.abort() }
  }, [open, language, catalogRetry])
  React.useEffect(() => {
    if (picker && options.length) document.getElementById(`${listId}-${Math.min(picker.index, options.length - 1)}`)?.scrollIntoView({ block: 'nearest' })
  }, [picker?.index, options.length, listId])

  const send = async (value) => {
    // T06 @ 引用：正文里的 @token 已按显示文本写入，picked（上游选择式引用）与 mentions（T06 菜单登记，全量 title）合并上报；
    // host 侧 normalizeMentions 按 id 去重，T06 条目（item:<id> 形状一致）优先保留。
    const message = mentionMessage(value ?? text, picked)
    if (!message || thinking || disabled || sendLock.current) return false
    sendLock.current = true
    setSending(true)
    setAt(null)
    hidePreviewCard()
    setPicker(null)
    setNotice('')
    const mergedMentions = [...mentions, ...picked.filter(p => !mentions.some(m => m.id === p.id))]
    // 请求失败保留正文和选择，用户可以原样重试。
    try {
      if (await (onSend || sendChat)(message, { mentions: mergedMentions, ...(pasted.current ? { pasted: true } : {}) })) {
        pasted.current = false
        if (input.current) input.current.value = ''   // textarea 受控 value={text}，但要立刻清掉镜像层残留
        setText('')
        setPicked([])
        setMentions([])
        renderMirror()
        return true
      }
      if (value !== undefined) setText(value)
      return false
    } finally { sendLock.current = false; setSending(false) }
  }
  React.useLayoutEffect(() => {
    if (selection.current === null || !input.current) return
    input.current.focus()
    input.current.setSelectionRange(selection.current, selection.current)
    selection.current = null
  })
  React.useEffect(() => {
    setText('')
    setPicked([])
    setPicker(null)
    setNotice('')
    setAt(null)
    setMentions([])
  }, [itemId])
  React.useEffect(() => {
    if (picker && options.length) document.getElementById(`${listId}-${Math.min(picker.index, options.length - 1)}`)?.scrollIntoView({ block: 'nearest' })
  }, [picker?.index, options.length, listId])

  const updateInput = (element) => {
    setText(element.value)
    setNotice('')
    setPicker(composing.current ? null : mentionToken(element.value, element.selectionStart, element.selectionEnd))
    renderMirror()
  }
  const choose = (option) => {
    const el = input.current
    if (!option || !picker || !catalogReady) return
    // 鼠标或方向键把光标移出原位置后，旧浮层不可继续修改正文。
    if (!el || el.selectionStart !== picker.caret || el.selectionEnd !== picker.caret) { setPicker(null); return }
    const next = addMention(picked, option, picker.trigger, maxMentions)
    if (next.error) { setNotice(t('最多选择 {max} 个引用或指令', { max: maxMentions })); return }
    const replacement = removeMentionToken(text, picker)
    if (!replacement) { setPicker(null); return }
    selection.current = replacement.caret
    setText(replacement.text)
    setPicked(next.picked)
    setPicker(null)
    setNotice('')
    renderMirror()
  }
  if (composerRef) composerRef.current = { focus: () => input.current?.focus(), send }
  const onKeyDown = (event) => {
    if (isComposing(event, composing.current)) return
    if (onAtKey(event)) return
    if (picker) {
      if (event.key === 'Escape') { event.preventDefault(); setPicker(null); return }
      if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) { setPicker(null); return }
      if (options.length && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
        event.preventDefault()
        const direction = event.key === 'ArrowDown' ? 1 : -1
        setPicker(current => ({ ...current, index: (Math.min(current.index, options.length - 1) + direction + options.length) % options.length }))
        return
      }
      if (!event.shiftKey && (event.key === 'Enter' || event.key === 'Tab') && (loading || catalogError || options.length)) {
        event.preventDefault()
        choose(options[Math.min(picker.index, options.length - 1)])
        return
      }
    }
    if (event.key === 'Backspace') {
      // T06 删除节奏：光标紧贴完整 token（@显示文本␣ 单空格收尾）时整块删；双空格状态第一下走原生（删保护空格）。
      // 正文 token 是 shortTitle 截断显示（2026-12-15 追加拍板），整块删按 shortTitle(x.title) 命中已登记 mention；
      // 整块删必须命中已登记 mention（终审 I1：手打的「@xxx 和 」这类裸 @ 段严禁被整段清掉）
      const ta = event.currentTarget
      if (ta.selectionStart === ta.selectionEnd && !event.altKey && !event.ctrlKey) {
        const before = ta.value.slice(0, ta.selectionStart)
        const atPos = before.lastIndexOf('@')
        const seg = atPos >= 0 ? before.slice(atPos) : ''
        const title = seg.length >= 3 ? seg.slice(1, -1) : ''
        const hit = mentions.find(x => (x.title ?? x.label) === title || shortTitle(x.title ?? x.label) === title || shortTitle(x.title ?? x.label).replace(/…$/, '') === title)
        if (seg.endsWith(' ') && !seg.endsWith('  ') && /^@\S/.test(seg) && title && hit) {
          event.preventDefault()
          const start = ta.selectionStart - seg.length
          ta.value = ta.value.slice(0, start) + ta.value.slice(ta.selectionEnd)
          ta.setSelectionRange(start, start)
          removeMention(hit.title ?? hit.label)
          setText(ta.value)
          renderMirror()
        }
      }
      return
    }
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); send() }
  }
  // 消息流 chip 悬浮预览：已登记 mention 按 id 精确反查；裸 @ chip 按 title 兜底（用户追加拍板：历史消息 @ 也统一超链接样式）
  const previewApi = React.useMemo(() => ({
    lookup(m) {
      const item = items.find(i => i.id === m.id)
      if (item) return { id: item.id, title: item.title, kind: item.kind, body: item.body, media: item.media, isSnapshot: false }
      for (const i of items) {
        const snap = validSnapshots(i).find(s => s.id === m.id)
        if (snap) return { id: snap.id, title: snap.title, kind: snap.kind, body: snap.body, media: snap.media, isSnapshot: true, meta: t('快照') }
      }
      return null
    },
    lookupByTitle(title) {
      const item = items.find(i => i.title === title)
      if (item) return { id: item.id, title: item.title, kind: item.kind, body: item.body, media: item.media, isSnapshot: false }
      for (const i of items) {
        const snap = validSnapshots(i).find(s => s.title === title)
        if (snap) return { id: snap.id, title: snap.title, kind: snap.kind, body: snap.body, media: snap.media, isSnapshot: true, meta: t('快照') }
      }
      return null
    },
    show(row, anchorRect) { showPreviewCard(row, anchorRect, hidePreviewCard) },
    hide() { hidePreviewCard() },
  }), [items])
  const lastBot = [...chat].reverse().find(m => m.role === 'assistant')

  return (
    <div className="md-chat">
      <header className="md-dock-head" data-window-drag="">{head}</header>
      {/* T01/T6：top（Studio=IdeaCard，全局对话=ModelAlert）固定在 header 下，不随消息滚动 */}
      {top}
      <div className="md-dock-scroll" ref={scroller} aria-live="polite">
        {chat.length === 0 && intro ? (
          <div className="md-dock-intro">
            <h3>{t('说一句话，')}<br />{t('剩下的我来补全。')}</h3>
            <p>{t('选题、灵感、内容、排期、风格和写作标准，都可以直接说。每一步都能撤销。')}</p>
            <p>{t('输入 @ 引用资料，输入 / 选择指令或 DSH Skill。')}</p>
          </div>
        ) : chat.map(message => <Message key={message.id} message={message} canUndoThis={message === lastBot && message.undoable} onPreview={previewApi} />)}
        {thinking ? <div className="md-msg is-bot"><span className="md-shimmer">{t('正在处理……')}</span></div> : null}
      </div>
      {suggestions?.length ? (
        <div className="md-suggest">
          {suggestions.slice(0, chat.length ? 2 : 4).map(row => <button type="button" key={row} onClick={() => send(row)} disabled={thinking || disabled}>{row}</button>)}
        </div>
      ) : null}
      <form className="md-composer" onSubmit={(event) => { event.preventDefault(); send() }}>
        {quote ? (
          <div className="md-composer-ctx">
            <Icon name="target" size={12} />
            <span>{quote.text ? t('{label}：{text}', { label: quote.label, text: quote.text }) : quote.label}</span>
            <button type="button" aria-label={t('取消引用')} onClick={() => { setDesk({ chatQuote: null }); onCancelQuote?.() }}><Icon name="close" size={11} /></button>
          </div>
        ) : null}
        {picked.length ? (
          <div className="md-mention-chips" aria-label={t('已选择的引用与指令')}>
            {picked.map(row => <span className="md-mention-chip" key={row.id}><span className="md-mention-label">{row.trigger}{row.label}</span><button type="button" disabled={thinking} aria-label={t('移除引用 {name}', { name: row.label })} onClick={() => { setPicked(current => current.filter(item => item.id !== row.id)); setNotice('') }}><Icon name="close" size={11} /></button></span>)}
          </div>
        ) : null}
        {picker ? (
          <div className="md-mention-picker">
            <div className="md-mention-help" role="status">{loading ? (catalogReady ? t('正在刷新引用，已有引用仍可选择') : t('正在读取引用……')) : catalogError === 'timeout' ? t('读取引用超时，请重试') : catalogError ? t('读取引用失败，请重试') : picked.length >= maxMentions ? t('最多选择 {max} 个引用或指令', { max: maxMentions }) : t('↑↓ 选择，Enter 或 Tab 确认，Esc 关闭')}</div>
            {catalogError ? <button type="button" aria-label={t('重试读取引用')} onMouseDown={event => event.preventDefault()} onClick={() => setCatalogRetry(value => value + 1)}>{t('重试读取引用')}</button> : null}
            <div id={listId} role="listbox" aria-label={picker.trigger === '@' ? t('可引用的资料') : t('可用的指令')}>
              {!loading && !catalogError && !options.length ? <p className="md-mention-help">{t('没有匹配项')}</p> : null}
              {options.map((option, index) => (
                <button
                  key={option.id}
                  id={`${listId}-${index}`}
                  type="button"
                  role="option"
                  tabIndex={-1}
                  aria-selected={index === Math.min(picker.index, options.length - 1)}
                  disabled={!catalogReady || picked.length >= maxMentions}
                  onMouseDown={event => event.preventDefault()}
                  onClick={() => choose(option)}
                  onMouseEnter={() => setPicker(current => current && ({ ...current, index }))}
                >
                  <span className="md-mention-option-head"><b>{option.name || option.id}</b><small>{option.group}</small></span>
                  {option.hint ? <span className="md-mention-option-hint">{option.hint}</span> : null}
                </button>
              ))}
            </div>
          </div>
        ) : null}
        <div className="md-at-mirror" ref={mirror} aria-hidden="true" />
        <textarea
          ref={input}
          rows={1}
          aria-label={t('给助手发消息')}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-haspopup="listbox"
          aria-controls={open ? listId : undefined}
          aria-activedescendant={open && options.length ? `${listId}-${Math.min(picker.index, options.length - 1)}` : undefined}
          aria-describedby={helpId}
          value={text}
          disabled={disabled || thinking}
          placeholder={placeholder}
          onPaste={(e) => { if ((e.clipboardData?.getData('text') ?? '').length > 200) pasted.current = true }}
          onChange={e => { setText(e.target.value); updateInput(e.target); detect() }}
          onClick={detect}
          onKeyUp={e => { if (!e.nativeEvent.isComposing) detect() }}
          onSelect={event => { if (picker && (event.target.selectionStart !== picker.caret || event.target.selectionEnd !== picker.caret)) setPicker(null) }}
          onBlur={() => setPicker(null)}
          onCompositionStart={() => { composing.current = true; setPicker(null) }}
          onCompositionEnd={event => { composing.current = false; updateInput(event.target); detect() }}
          onKeyDown={onKeyDown}
        />
        <button type="submit" className="md-send" aria-label={t('发送')} disabled={(!text.trim() && !picked.length) || thinking || disabled}><Icon name="send" size={15} /></button>
        <span id={helpId} className="md-mention-status" role="status">{notice || (picked.length ? t('已选择 {n}/{max} 个引用或指令', { n: picked.length, max: maxMentions }) : t('输入 @ 引用资料，输入 / 选择指令或 DSH Skill。'))}</span>
        {atOpen && itemId ? (
          <AtMenu
            mode={at.mode}
            subOf={at.subOf}
            query={at.query}
            items={items}
            focusId={itemId}
            onPick={pick}
            onBack={() => setAt({ mode: 'root', subOf: null, query: '', pending: at.pending })}
            onHover={(row, anchorRect) => row ? showPreviewCard(row, anchorRect, hidePreviewCard) : hidePreviewCard()}
            onLeavePreview={() => hidePreviewCard()}
          />
        ) : null}
      </form>
    </div>
  )
}

/** 选到了模型但调用失败：把服务返回的原因摆出来，不说成「没连上」。 */
function ModelAlert({ model, error }) {
  return (
    <div className="md-model-alert" role="status">
      <strong>{t('模型 {model} 调用失败', { model })}</strong>
      <p>{error.length > 280 ? `${error.slice(0, 280)}…` : error}</p>
    </div>
  )
}

export function ChatDock() {
  const model = useDesk(s => s.model)
  const modelOk = useDesk(s => s.modelOk)
  const modelError = useDesk(s => s.modelError)
  const hasChat = useDesk(s => s.state.chat.some(m => !m.itemId))
  return (
    <aside className="md-dock" aria-label={t('对话助手')}>
      <ChatPanel
        head={(
          <>
            <h2>{t('助手')}</h2>
            <span className={`md-engine ${!model ? '' : modelOk === false ? 'is-down' : 'is-live'}`} title={!model ? t('当前没有可用模型，只能处理常见说法') : modelOk === false ? `${t('模型 {model} 调用失败，现在只能处理常见说法。', { model })}${modelError ? `\n${modelError}` : ''}` : t('使用 DeepSeek Harness 当前模型 {model}', { model })}>
              <i />{!model ? t('本地规则') : modelOk === false ? t('模型调用失败') : model}
            </span>
            <span style={{ flex: 1 }} />
            {hasChat ? <IconButton icon="refresh" label={t('清空对话')} onClick={clearChat} /> : null}
            <IconButton icon="close" label={t('收起对话')} onClick={() => setDesk({ dockOpen: false })} />
          </>
        )}
        top={model && modelOk === false && modelError ? <ModelAlert model={model} error={modelError} /> : null}
        suggestions={SUGGESTIONS.map(row => t(row))}
        placeholder={t('想改什么，直接说')}
      />
    </aside>
  )
}

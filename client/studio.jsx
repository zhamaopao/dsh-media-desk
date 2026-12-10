// 点开灵感后的工作区：左边对话，右边是一张稿面。稿面的格子一开始就排好，同时开工，一点点长满。
import React from 'react'
import { ChatPanel } from './chat.jsx'
import { downloadCover } from './cover.js'
import { Media } from './card.jsx'
import { cancelProduce, closeItem, dispatchOps, regenAsset, revealSaved, runProduce, saveLayout, saveProduced, setDesk, toast, useDesk, watchProduction } from './desk.js'
import { plural, t } from './i18n.js'
import { Dialog, Icon, IconButton } from './ui.jsx'

import { KIND_LABEL, SPRING_SNAP, SPRING_SOFT, STYLE_CATEGORIES, fmtDate, fmtWhen, reducedMotion, renderMarkdown, styleIcon, textLength, toLocalInput } from './util.js'

const isBusy = asset => ['pending', 'running'].includes(asset?.status)

function unescapeJson(text) {
  try {
    return JSON.parse(`"${text}"`)
  } catch {
    return text
  }
}

function AutoText({ value, onCommit, className, label, disabled }) {
  const [draft, setDraft] = React.useState(value ?? '')
  const ref = React.useRef(null)
  React.useEffect(() => setDraft(value ?? ''), [value])
  React.useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [draft])
  return (
    <textarea ref={ref} rows={1} aria-label={label} className={className} value={draft} disabled={disabled}
      onChange={e => setDraft(e.target.value)} onBlur={() => { if (draft.trim() && draft !== (value ?? '')) onCommit(draft) }} />
  )
}

function askAbout(label, text = '') {
  setDesk({ chatQuote: { label, text }, studioDock: true })
}

/** 一张图。空的时候只有底色和淡淡的记号，不放文字。 */
function Plate({ asset, paper = false, mark = null, alt = '', onOpen, onRetry }) {
  const status = asset?.status ?? 'idle'
  const clickable = Boolean(asset?.src && onOpen)
  const retry = onRetry && ['failed', 'skipped', 'idle'].includes(status) && !asset?.src
  return (
    <div className={`md-plate ${paper ? 'is-paper' : 'is-wash'} ${clickable ? 'is-clickable' : ''}`} data-status={status} onClick={clickable ? onOpen : undefined} role={clickable ? 'button' : undefined} tabIndex={clickable ? 0 : undefined} onKeyDown={clickable ? (event) => { if (event.key === 'Enter') onOpen(event) } : undefined} aria-label={clickable ? t('查看 {name}', { name: alt }).trim() : undefined}>
      {asset?.src ? <img key={asset.src} src={asset.src} alt={alt} draggable={false} /> : mark ? <span className="md-plate-mark" aria-hidden="true">{mark}</span> : null}
      {retry ? <button type="button" className="md-plate-failed" title={asset?.error} onClick={(event) => { event.stopPropagation(); onRetry() }}><Icon name="refresh" size={12} />{status === 'failed' ? t('没画成，重画') : t('画这张')}</button>
        : status === 'failed' ? <span className="md-plate-failed" title={asset.error}><Icon name="refresh" size={12} />{t('没画成')}</span> : null}
    </div>
  )
}

/** 进度：放在对话栏里，像助手在汇报。 */
function ProgressCard({ production, live, settings }) {
  const running = production.status === 'running'
  const ready = settings?.imageReady && production.withImages !== false
  const words = textLength(production.article || live?.text || '')
  const visuals = [production.cover, ...(production.images ?? [])].filter(Boolean)
  const shots = production.shots ?? []
  const count = list => list.filter(a => a.src).length
  const planned = production.stage !== 'brief'
  const steps = [
    { label: t('标题和封面字'), done: planned, active: !planned },
    { label: production.article ? t('脚本 {n} 字', { n: words, s: plural(words, '', 's') }) : words ? t('正在写 {n} 字', { n: words, s: plural(words, '', 's') }) : t('脚本'), done: Boolean(production.article), active: planned && !production.article },
    ...(ready ? [
      { label: t('封面和配图 {done}/{total}', { done: count(visuals), total: visuals.length || 1 + (settings?.imageCount ?? 2) }), done: planned && visuals.length > 0 && !visuals.some(isBusy), active: visuals.some(isBusy) },
      { label: t('分镜 {done}/{total}', { done: count(shots), total: shots.length || settings?.shotCount || 6 }), done: planned && shots.length > 0 && !shots.some(isBusy), active: shots.some(isBusy) },
    ] : []),
  ]
  return (
    <div className="md-progress-card">
      {steps.map((step, index) => (
        <div key={index} className={`md-progress-step ${step.done ? 'is-done' : step.active && running ? 'is-active' : ''}`}>
          <i>{step.done ? <Icon name="check" size={10} stroke={2.6} /> : null}</i>
          <span>{step.active && running ? <span className="md-shimmer">{step.label}</span> : step.label}</span>
        </div>
      ))}
      {running ? <button type="button" className="md-link-btn" onClick={() => cancelProduce(production.id)}>{t('取消')}</button> : null}
    </div>
  )
}

/** 灵感的正文：墙上卡片里看得见的那段，进了工作区也要在。长的先收起几行。 */
function IdeaBody({ item, disabled }) {
  const body = item.body ?? ''
  const long = body.length > 90 || body.split('\n').length > 4
  const [open, setOpen] = React.useState(false)
  React.useEffect(() => setOpen(false), [item.id])
  if (!body) return null
  return (
    <div className="md-idea-body-wrap">
      <div className={`md-idea-body-clip ${long && !open ? 'is-clipped' : ''}`} onFocus={() => setOpen(true)}>
        <AutoText className="md-idea-body" label={t('灵感正文')} value={body} disabled={disabled} onCommit={next => dispatchOps([{ op: 'update_item', id: item.id, body: next }], { label: t('修改正文'), silent: true })} />
      </div>
      {long ? <button type="button" className="md-link-btn" aria-expanded={open} onClick={() => setOpen(value => !value)}>{open ? t('收起') : t('展开全文')}</button> : null}
    </div>
  )
}

const FORMAT_OPTIONS = [
  { id: 'script', label: '脚本', hint: '口播脚本：一句话一行，一段一段' },
  { id: 'article', label: '文章', hint: '文章：一个一个自然段' },
]

/** 对话栏顶部：这条灵感，以及唯一的入口。 */
function IdeaCard({ item, live, settings }) {
  const production = item.production
  const running = production?.status === 'running'
  const styles = useDesk(s => s.state.styles ?? [])
  const activeId = useDesk(s => s.state.activeStyleId)
  const [draw, setDraw] = React.useState(null)
  React.useEffect(() => setDraw(null), [item.id])
  // 单次选择优先，其次沿用这条成稿上次的选择，最后取设置里的默认值
  const withImages = draw ?? (production?.withImages !== undefined ? production.withImages : settings?.generateImages !== false)
  const canStart = !production || !['running', 'done'].includes(production.status)
  const format = useDesk(s => s.state.draftFormat) === 'article' ? 'article' : 'script'
  return (
    <div className="md-idea-card">
      <span className="md-idea-label">{t('灵感')} · {fmtDate(item.createdAt)}</span>
      <AutoText className="md-idea-text" label={t('灵感')} value={item.title} disabled={running} onCommit={title => dispatchOps([{ op: 'update_item', id: item.id, title }], { label: t('修改灵感'), silent: true })} />
      <IdeaBody item={item} disabled={running} />
      {validSnapshots(item).length ? (
        <button type="button" className="md-lib-btn" disabled={running} onClick={() => setDesk({ library: { itemId: item.id } })}>
          <span className="md-lib-inner">
            <Icon name="folder" size={15} />
            <span>{t('素材库')}</span>
            <span className="md-lib-count">{t('{n} 条', { n: validSnapshots(item).length })}</span>
          </span>
        </button>
      ) : null}
      {!running ? (
        <div className="md-style-pick" role="radiogroup" aria-label={t('体裁')}>
          <span>{t('体裁')}</span>
          <div className="md-format-seg">
            {FORMAT_OPTIONS.map(option => (
              <button type="button" key={option.id} role="radio" aria-checked={format === option.id} className={format === option.id ? 'is-on' : ''} title={t(option.hint)}
                onClick={() => { if (format !== option.id) dispatchOps([{ op: 'set_format', format: option.id }], { label: t('切换体裁'), silent: true }) }}>{t(option.label)}</button>
            ))}
          </div>
        </div>
      ) : null}
      {!running && production?.status === 'done' && (production.format ?? 'script') !== format ? <p className="md-idea-hint">{t('这篇是按另一种体裁写的，重新成稿后生效。')}</p> : null}
      {!running ? (
        <label className="md-style-pick is-follow">
          <span>{t('风格')}</span>
          <select aria-label={t('风格')} value={activeId ?? ''} onChange={e => dispatchOps([{ op: 'set_style', id: e.target.value || null }], { label: t('切换风格'), silent: true })}>
            <option value="">{t('默认')}</option>
            {styles.some(style => !style.preset) ? <optgroup label={t('我的风格')}>{styles.filter(style => !style.preset).map(style => <option key={style.id} value={style.id}>{styleIcon(style)} {style.name}</option>)}</optgroup> : null}
            {STYLE_CATEGORIES.map(name => <optgroup key={name} label={t(name)}>{styles.filter(style => style.preset && style.category === name).map(style => <option key={style.id} value={style.id}>{styleIcon(style)} {style.name}</option>)}</optgroup>)}
          </select>
        </label>
      ) : null}
      {canStart ? (
        <div className="md-go-row">
          <button type="button" className="md-go" onClick={() => runProduce(item.id, { withImages })}>{t('一键成稿')}</button>
          <label className="md-go-option">
            <input type="checkbox" checked={withImages} onChange={e => setDraw(e.target.checked)} />
            {t('生成图片')}
          </label>
        </div>
      ) : null}
      {running ? <ProgressCard production={{ ...production, id: item.id }} live={live} settings={settings} /> : null}
      {production?.status === 'failed' ? <p className="md-idea-hint is-error">{production.error}</p> : null}
      {canStart && !withImages ? <p className="md-idea-hint">{t('这次只出文字版，之后仍可以单张补画。')}</p> : null}
      {canStart && withImages && !settings?.imageReady ? <p className="md-idea-hint">{t('接入生图模型后，封面和分镜也会画好。')}<button type="button" onClick={() => setDesk({ settingsOpen: true })}>{t('去接入')}</button></p> : null}
      {production?.notice ? <p className="md-idea-hint">{production.notice}</p> : null}
    </div>
  )
}

/** 视频封面：画面叠大字。没有画面时是一张渐变的纯文字封面。 */
function Poster({ production, item, onOpen, onRetry }) {
  const src = production?.cover?.src ?? (!production ? item.media?.poster ?? (item.media?.src && item.kind !== 'video' ? item.media.src : null) : null)
  const text = production?.stage === 'brief' ? '' : production?.coverText || production?.title || ''
  const status = production?.cover?.status ?? 'idle'
  return (
    <div className={`md-poster ${src ? '' : 'is-type'}`} data-status={status} onClick={production?.cover?.src ? onOpen : undefined} role={production?.cover?.src ? 'button' : undefined}>
      {src ? <img key={src} src={src} alt={t('视频封面')} draggable={false} /> : null}
      {text ? <b>{text}</b> : null}
      {onRetry && ['failed', 'skipped'].includes(status) ? <button type="button" className="md-plate-failed" title={production?.cover?.error} onClick={(event) => { event.stopPropagation(); onRetry() }}><Icon name="refresh" size={12} />{status === 'failed' ? t('封面没画成，重画') : t('画封面')}</button> : null}
    </div>
  )
}

function Stat({ icon, value, unit }) {
  return <span className="md-hero-stat"><Icon name={icon} size={13} /><b>{value}</b>{unit}</span>
}

/** 主视觉：渐变底、大标题、数字，右边是视频封面和配图的拼贴。 */
function HeroTile({ item, live, onView, onDeleteAsk, style }) {
  const settings = useDesk(s => s.settings)
  const production = item.production
  const running = production?.status === 'running'
  const liveTitle = production?.stage === 'brief' && live?.title ? unescapeJson(live.title) : null
  const title = liveTitle ?? production?.title ?? item.title
  const words = textLength(production?.article || live?.text || '')
  const shots = production?.shots ?? []
  const seconds = shots.reduce((sum, shot) => sum + (shot.seconds ?? 0), 0)
  const images = production?.images ?? []
  const done = production?.status === 'done'
  const pictures = [production?.cover, ...images].filter(a => a?.src).length
  const showFigures = (settings?.imageReady && production?.withImages !== false) || images.some(a => a?.src)
  const [saving, setSaving] = React.useState(false)
  const copy = async () => {
    await navigator.clipboard.writeText(`# ${production.title}\n\n${production.article}`)
    toast(production.format === 'article' ? t('文章已复制') : t('脚本已复制'))
  }
  const save = async () => {
    setSaving(true)
    await saveProduced(item.id)
    setSaving(false)
  }
  const again = () => setDesk({
    dialog: {
      title: t('重新成稿'),
      submitLabel: t('重新生成'),
      initial: { withImages: production?.withImages !== false },
      fields: [
        { name: 'note', label: t('现在的文章、封面和分镜会被替换，也会再消耗一次模型额度。'), type: 'hidden' },
        { name: 'withImages', label: t('同时生成封面、配图和分镜图'), type: 'checkbox' },
      ],
      onSubmit: values => runProduce(item.id, { withImages: values.withImages !== false }),
    },
  })
  const figures = images.length ? images : [null, null].slice(0, settings?.imageCount ?? 2)
  return (
    <section className={`md-tile md-tile-hero ${running ? 'is-running' : ''}`} style={style}>
      <div className="md-hero-copy">
        <AutoText className={`md-hero-title ${production ? '' : 'is-idle'}`} label={t('标题')} value={title} disabled={!done} onCommit={next => dispatchOps([{ op: 'update_production', id: item.id, title: next }], { label: t('修改标题'), silent: true })} />
        <div className="md-hero-stats">
          {words ? <Stat icon="pen" value={words} unit={t('字', { s: plural(words, '', 's') })} /> : null}
          {shots.length ? <Stat icon="film" value={shots.length} unit={t('镜', { s: plural(shots.length, '', 's') })} /> : null}
          {seconds ? <Stat icon="clock" value={seconds} unit={t('秒')} /> : null}
          {pictures ? <Stat icon="image" value={pictures} unit={t('张图', { s: plural(pictures, '', 's') })} /> : null}
        </div>
        {done ? (
          <div className="md-hero-actions">
            <button type="button" className="md-pill is-primary" onClick={copy}><Icon name="copy" size={14} />{production?.format === 'article' ? t('复制文章') : t('复制脚本')}</button>
            <button type="button" className="md-pill" onClick={save} disabled={saving}><Icon name="save" size={14} />{saving ? t('保存中…') : t('保存')}</button>
            <button type="button" className="md-pill" onClick={() => downloadCover({ src: production.cover?.src, text: production.coverText || production.title }, production.title).catch(err => toast(err.message, { error: true }))}><Icon name="image" size={14} />{t('下载封面')}</button>
            <label className="md-pill md-date-pill">
              <Icon name="calendar" size={14} />{item.scheduledAt ? fmtWhen(item.scheduledAt) : t('排期')}
              <input type="datetime-local" aria-label={t('排期')} value={toLocalInput(item.scheduledAt)} onClick={(event) => { try { event.currentTarget.showPicker() } catch { /* 不支持时用原生交互 */ } }} onChange={(event) => {
                const when = event.target.value ? new Date(event.target.value).toISOString() : null
                dispatchOps([{ op: 'schedule_item', id: item.id, scheduledAt: when }], { label: t('修改排期'), silent: true })
              }} />
            </label>
          </div>
        ) : null}
      </div>
      <div className="md-collage">
        <div className="md-collage-main"><Poster production={production} item={item} onOpen={() => onView('cover')} onRetry={settings?.imageReady && production?.status === 'done' && production.cover ? () => regenAsset(item.id, 'cover') : undefined} /></div>
        {showFigures ? figures.map((image, i) => <div key={i} className={`md-collage-side is-${i}`}><Plate asset={image} alt={image?.caption ?? t('配图 {n}', { n: i + 1 })} onOpen={image?.src ? () => onView(`image:${i}`) : undefined} onRetry={image && settings?.imageReady && production?.status === 'done' ? () => regenAsset(item.id, `image:${i}`) : undefined} /></div>) : null}
      </div>
      <div className="md-hero-corner">
        {production?.savedAt ? <IconButton icon="folder" label={t('打开保存的文件夹')} onClick={() => revealSaved(item.id)} /> : null}
        {done ? <IconButton icon="refresh" label={t('重新成稿')} onClick={again} /> : null}
        <IconButton icon="gear" label={t('设置')} onClick={() => setDesk({ settingsOpen: true })} />
        <IconButton icon="trash" label={t('删除这条灵感')} onClick={() => {
          // 会连带丢失已合并快照时先确认（与素材库移除确认同款交互）；普通条目保持无确认直删
          const snapshots = validSnapshots(item)
          if (!snapshots.length) {
            dispatchOps([{ op: 'delete_item', id: item.id }], { label: t('删除《{title}》', { title: item.title.slice(0, 10) }) })
            closeItem()
            return
          }
          onDeleteAsk(item, snapshots)
        }} />
      </div>
    </section>
  )
}

/** 把配图插回文章：优先放到对应小标题那一节的末尾。 */
function ArticleBody({ production, text, onView, proseClass = 'md-prose' }) {
  const sections = React.useMemo(() => text.split(/\n(?=##\s)/).map(part => ({ text: part, heading: /^##\s+(.+)/.exec(part)?.[1]?.trim() ?? '' })), [text])
  const images = production?.images ?? []
  const placed = React.useMemo(() => {
    const map = new Map()
    images.forEach((image, i) => {
      if (!image.src) return
      let at = sections.findIndex(s => image.anchor && s.heading === image.anchor)
      if (at < 0) at = Math.min(sections.length - 1, Math.round(((i + 1) * sections.length) / (images.length + 1)))
      if (!map.has(at)) map.set(at, [])
      map.get(at).push({ image, i })
    })
    return map
  }, [images, sections])
  return (
    <div className="md-article">
      {sections.map((section, index) => (
        <React.Fragment key={index}>
          {/* renderMarkdown 会先转义，模型输出里的 HTML 不会执行 */}
          <div className={proseClass} dangerouslySetInnerHTML={{ __html: renderMarkdown(section.text) }} />
          {(placed.get(index) ?? []).map(({ image, i }) => (
            <figure key={i} className="md-article-figure">
              <Plate asset={image} alt={image.caption} onOpen={() => onView(`image:${i}`)} />
              {image.caption ? <figcaption>{image.caption}</figcaption> : null}
            </figure>
          ))}
        </React.Fragment>
      ))}
    </div>
  )
}

function ArticleTile({ item, live, open, onToggle, onView, tileRef }) {
  const production = item.production
  const running = production?.status === 'running'
  const scroller = React.useRef(null)
  const [editing, setEditing] = React.useState(false)
  const [picked, setPicked] = React.useState(null)
  const article = production?.article ?? ''
  const [draft, setDraft] = React.useState(article)
  React.useEffect(() => setDraft(article), [article])
  const text = article || (live?.text ?? '').replace(/^\s*#\s+.*\n?/, '')
  const streaming = running && !article
  React.useEffect(() => {
    if (streaming && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight
  }, [text, streaming])
  // 写完之后回到开头，从第一句读起
  React.useEffect(() => {
    if (article && scroller.current) scroller.current.scrollTop = 0
  }, [Boolean(article)]) // eslint-disable-line react-hooks/exhaustive-deps
  const save = () => {
    if (draft !== article) dispatchOps([{ op: 'update_production', id: item.id, article: draft }], { label: t('修改文章'), silent: true })
    setEditing(false)
  }
  const copy = async () => {
    await navigator.clipboard.writeText(`# ${production?.title || item.title}\n\n${article}`)
    toast(production?.format === 'article' ? t('文章已复制') : t('脚本已复制'))
  }
  // 选中一段，交给助手改
  const onMouseUp = () => {
    const selection = window.getSelection()
    const value = selection?.toString().trim()
    if (!value || value.length < 4 || !article || !scroller.current?.contains(selection.anchorNode)) {
      setPicked(null)
      return
    }
    const rect = selection.getRangeAt(0).getBoundingClientRect()
    const box = tileRef.current.getBoundingClientRect()
    setPicked({ text: value, x: Math.max(70, Math.min(rect.left - box.left + rect.width / 2, box.width - 70)), y: rect.top - box.top })
  }
  const words = textLength(text)
  // 正在写和写好的稿子看它自己的体裁；还没写的看当前选的
  const chosen = useDesk(s => s.state.draftFormat)
  const isArticle = (production?.format ?? chosen) === 'article'
  const name = isArticle ? t('文章') : t('脚本')
  const heading = production?.title || item.title
  const proseClass = `md-prose ${isArticle ? 'is-article' : 'is-script'}`
  return (
    <>
      <header className="md-tile-head">
        <h2>{name}</h2>
        <span className="md-grow" />
        {article ? (
          <>
            {editing ? <button type="button" className="md-btn is-small" onClick={save}><Icon name="check" size={13} />{t('完成')}</button> : <IconButton icon="edit" label={t('直接修改')} onClick={() => setEditing(true)} />}
            <IconButton icon="copy" label={isArticle ? t('复制文章') : t('复制脚本')} onClick={copy} />
            <IconButton icon={open ? 'close' : 'expand'} label={open ? t('收起') : t('放大阅读')} onClick={onToggle} />
          </>
        ) : null}
      </header>
      {editing ? (
        <textarea className="md-article-edit" aria-label={name} value={draft} onChange={e => setDraft(e.target.value)} onBlur={save} />
      ) : text ? (
        <div className="md-article-scroll" ref={scroller} onMouseUp={onMouseUp} onScroll={() => setPicked(null)}>
          <h1 className="md-article-title">{heading}</h1>
          {open ? <ArticleBody production={production} text={text} onView={onView} proseClass={proseClass} /> : <div className={proseClass} dangerouslySetInnerHTML={{ __html: renderMarkdown(text) }} />}
        </div>
      ) : (
        <div className={`md-skeleton ${running ? '' : 'is-still'}`} aria-hidden="true">{Array.from({ length: 12 }, (_, i) => <i key={i} />)}</div>
      )}
      {picked ? (
        <button type="button" className="md-pick" style={{ left: picked.x, top: picked.y }} onMouseDown={e => e.preventDefault()} onClick={() => {
          askAbout(t('这段'), picked.text)
          setPicked(null)
          window.getSelection()?.removeAllRanges()
        }}><Icon name="chat" size={12} />{t('让助手改这段')}</button>
      ) : null}
      {words && streaming ? <span className="md-tile-foot">{t('{n} 字', { n: words, s: plural(words, '', 's') })}</span> : null}
    </>
  )
}

function ShotsTile({ item, live, count, open, onToggle, onView }) {
  const imageReady = useDesk(s => s.settings?.imageReady)
  const shots = item.production?.shots ?? []
  const visuals = live?.visuals ?? []
  // 策划案还在写的时候，分镜说明已经一格一格出现了
  const cells = shots.length ? shots : Array.from({ length: count }, (_, i) => ({ no: i + 1, visual: visuals[i] ? unescapeJson(visuals[i]) : '', status: item.production?.status === 'running' ? 'pending' : 'idle' }))
  const copy = async () => {
    const table = shots.map((s, i) => t('{no}. {shot}｜{sec} 秒\n画面：{visual}\n口播：{voice}', { no: i + 1, shot: t(s.shot), sec: s.seconds, visual: s.visual, voice: s.voice })).join('\n\n')
    await navigator.clipboard.writeText(table)
    toast(t('分镜脚本已复制'))
  }
  const total = shots.reduce((sum, shot) => sum + (shot.seconds ?? 0), 0)
  return (
    <>
      <header className="md-tile-head">
        <h2>{t('分镜头脚本')}</h2>
        {total ? <span className="md-tile-meta">{t('约 {n} 秒', { n: total })}</span> : null}
        <span className="md-grow" />
        {shots.length ? (
          <>
            <IconButton icon="copy" label={t('复制分镜脚本')} onClick={copy} />
            <IconButton icon={open ? 'close' : 'expand'} label={open ? t('收起') : t('放大')} onClick={onToggle} />
          </>
        ) : null}
      </header>
      <div className="md-shots" style={{ '--rows2': Math.ceil(cells.length / 2), '--rows3': Math.ceil(cells.length / 3) }}>
        {cells.map((shot, index) => (
          <figure key={index} className="md-shot">
            <Plate asset={shot} paper alt={shot.visual} mark={String(shot.no ?? index + 1).padStart(2, '0')} onOpen={shot.src ? () => onView(`shot:${index}`) : undefined} onRetry={imageReady && item.production?.status === 'done' && shot.prompt !== undefined ? () => regenAsset(item.id, `shot:${index}`) : undefined} />
            <figcaption>
              <span className="md-shot-meta"><b>{String(shot.no ?? index + 1).padStart(2, '0')}</b>{shot.shot ? ` ${t(shot.shot)} · ${t('{n} 秒', { n: shot.seconds })}` : ''}</span>
              <p>{shot.voice || shot.visual}</p>
            </figcaption>
          </figure>
        ))}
      </div>
    </>
  )
}

function assetList(production) {
  return [
    ...(production?.cover?.src || production?.cover ? [{ target: 'cover', asset: production.cover, label: t('视频封面') }] : []),
    ...(production?.images ?? []).map((asset, i) => ({ target: `image:${i}`, asset, label: t('配图 {n}', { n: i + 1 }), note: asset.caption })),
    ...(production?.shots ?? []).map((asset, i) => ({ target: `shot:${i}`, asset, label: t('第 {n} 镜', { n: i + 1 }), note: [asset.visual, asset.voice].filter(Boolean).join(' · '), paper: true })),
  ]
}

/** 查看大图：左右键切换，可以重画、下载，或者让助手改。 */
function Viewer({ item, target, onChange, onClose }) {
  const imageReady = useDesk(s => s.settings?.imageReady)
  const list = assetList(item.production).filter(row => row.asset?.src || isBusy(row.asset))
  const index = Math.max(0, list.findIndex(row => row.target === target))
  const current = list[index]
  const ref = React.useRef(null)
  React.useEffect(() => {
    const onKey = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
      if (event.key === 'ArrowRight' && list[index + 1]) onChange(list[index + 1].target)
      if (event.key === 'ArrowLeft' && list[index - 1]) onChange(list[index - 1].target)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [index, list, onChange, onClose])
  React.useLayoutEffect(() => {
    if (reducedMotion()) return
    ref.current?.animate([{ opacity: 0, transform: 'scale(.94)' }, { opacity: 1, transform: 'none' }], { duration: SPRING_SNAP.duration, easing: SPRING_SNAP.easing })
  }, [])
  if (!current) return null
  return (
    <div className="md-viewer" role="dialog" aria-label={current.label} onClick={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <div className="md-viewer-card" ref={ref}>
        <div className={`md-viewer-image ${current.paper ? 'is-paper' : ''}`}>
          {current.asset.src ? <img key={current.asset.src} src={current.asset.src} alt={current.label} /> : null}
          {isBusy(current.asset) ? <span className="md-viewer-busy"><span className="md-shimmer">{t('正在重画…')}</span></span> : null}
        </div>
        <footer>
          <div className="md-viewer-text"><b>{current.label}</b>{current.note ? <span>{current.note}</span> : null}</div>
          <IconButton icon="chevL" label={t('上一张')} disabled={!list[index - 1]} onClick={() => list[index - 1] && onChange(list[index - 1].target)} />
          <IconButton icon="chevR" label={t('下一张')} disabled={!list[index + 1]} onClick={() => list[index + 1] && onChange(list[index + 1].target)} />
          <button type="button" className="md-pill" onClick={() => { askAbout(current.label); onClose() }}><Icon name="chat" size={13} />{t('让助手改')}</button>
          {imageReady ? <button type="button" className="md-pill" disabled={isBusy(current.asset)} onClick={() => regenAsset(item.id, current.target)}><Icon name="refresh" size={13} />{t('重画')}</button> : null}
          {current.asset.src ? <a className="md-pill" href={current.asset.src} download><Icon name="save" size={13} />{t('下载')}</a> : null}
          <IconButton icon="close" label={t('关闭')} onClick={onClose} />
        </footer>
      </div>
    </div>
  )
}

function Sheet({ item, live, layout, onDragging, commitLayout, liveLayout, setLiveLayout }) {
  const settings = useDesk(s => s.settings)
  const [open, setOpen] = React.useState(null)
  const [viewing, setViewing] = React.useState(null)
  const [deleteAsk, setDeleteAsk] = React.useState(null) // { item, snapshots }
  const sheetRef = React.useRef(null)
  const [sheetH, setSheetH] = React.useState(0)
  const [artEdge, setArtEdge] = React.useState(null) // article 格右缘 x（相对 Sheet），握把定位与换算基准
  const effHero = liveLayout?.heroHeight ?? layout.heroHeight
  const effRatio = liveLayout?.articleRatio ?? layout.articleRatio
  const bento = React.useRef(null)
  const tiles = React.useRef({})
  const articleRef = React.useRef(null)
  const origin = React.useRef(null)
  const closing = React.useRef(false)

  const expand = (name) => {
    const box = bento.current.getBoundingClientRect()
    const rect = tiles.current[name].getBoundingClientRect()
    origin.current = { left: `${rect.left - box.left}px`, top: `${rect.top - box.top}px`, width: `${rect.width}px`, height: `${rect.height}px` }
    setOpen(name)
  }
  const collapse = React.useCallback(() => {
    setOpen((name) => {
      if (!name || closing.current) return name
      const el = tiles.current[name]
      if (reducedMotion() || !el || !origin.current) return null
      closing.current = true
      const box = bento.current.getBoundingClientRect()
      const animation = el.animate([{ left: '0px', top: '0px', width: `${box.width}px`, height: `${box.height}px` }, origin.current], { duration: SPRING_SNAP.duration, easing: SPRING_SNAP.easing, fill: 'forwards' })
      animation.onfinish = () => {
        closing.current = false
        animation.cancel()
        setOpen(null)
      }
      return name
    })
  }, [])
  const toggle = name => (open === name ? collapse() : expand(name))

  // 格子从原位放大到铺满
  React.useLayoutEffect(() => {
    if (!open || reducedMotion()) return
    const box = bento.current.getBoundingClientRect()
    tiles.current[open]?.animate([origin.current, { left: '0px', top: '0px', width: `${box.width}px`, height: `${box.height}px` }], { duration: SPRING_SOFT.duration, easing: SPRING_SOFT.easing })
  }, [open])

  // T02：稿面高度实时跟踪（hero 上限 = 稿面 50%，随窗口变）
  React.useEffect(() => {
    const el = sheetRef.current
    if (!el || typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver(() => {
      setSheetH(el.clientHeight)
      const artR = articleRef.current?.getBoundingClientRect()
      if (artR) setArtEdge(artR.right - el.getBoundingClientRect().left)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // article 格右缘变化（ratio 拖动/内容变化）时同步握把位置
  React.useLayoutEffect(() => {
    const artR = articleRef.current?.getBoundingClientRect()
    const el = sheetRef.current
    if (artR && el && !open) setArtEdge(artR.right - el.getBoundingClientRect().left)
  }, [effRatio, open, layout.chatWidth])

  React.useEffect(() => {
    if (!open) return undefined
    const onKey = (event) => {
      if (event.key === 'Escape' && !viewing) {
        event.preventDefault()
        collapse()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, viewing, collapse])

  const tile = name => ({
    ref: (el) => {
      tiles.current[name] = el
      if (name === 'article') articleRef.current = el
    },
    className: `md-tile md-tile-${name} ${open === name ? 'is-open' : ''}`,
  })
  return (
    <div className="md-sheet" ref={sheetRef}>
      <div className={`md-bento ${open ? 'has-open' : ''}`} ref={bento} style={{ gridTemplateColumns: `${effRatio}fr ${100 - effRatio}fr` }}>
        <HeroTile item={item} live={live} onView={setViewing} onDeleteAsk={(it, snaps) => setDeleteAsk({ item: it, snapshots: snaps })} style={{ height: effHero }} />
        <section {...tile('article')}>
          <ArticleTile item={item} live={live} open={open === 'article'} onToggle={() => toggle('article')} onView={setViewing} tileRef={articleRef} />
        </section>
        <section {...tile('shots')}>
          <ShotsTile item={item} live={live} count={settings?.shotCount ?? 6} open={open === 'shots'} onToggle={() => toggle('shots')} onView={setViewing} />
        </section>
      </div>
      {/* T02 三条握把：expand（has-open）时隐藏；hero/article 线坐标相对 Sheet。min/max 换算见 DESIGN §2.3 */}
      {!open && layout ? (
        <>
          {/* 中横线：hero 高度（下拉=hero 变高）。上限 = 稿面 50%（动态） */}
          <Resizer
            kind="h"
            container=".md-sheet"
            style={{ top: effHero + 5, left: '50%', marginLeft: -22 }}
            min={LAYOUT_LIMITS.heroHeight.min}
            max={Math.min(LAYOUT_LIMITS.heroHeight.max, Math.floor((sheetH || 600) * 0.5))}
            value={effHero}
            toValue={(ev, box) => ev.clientY - box.top - 5}
            onChange={(v) => { onDragging(true); setLiveLayout(s => ({ ...(s ?? {}), heroHeight: Math.round(v) })); commitLayout({ heroHeight: Math.round(v) }) }}
            onCommit={() => { onDragging(false); setLiveLayout(s => ({ ...s, heroHeight: undefined })) }}
          />
          {/* 右竖线：文章列占比（左拖=文章变宽）。grid 两列 `${ratio}fr ${100-ratio}fr`。
              toValue 用起点差分：起点值 + (鼠标位移 / 可用宽 × 100)。可用宽 = bento 内容宽 - chatWidth（均不含 gap，与 fr 分配同口径） */}
          <Resizer
            kind="v"
            container=".md-sheet"
            style={{ left: artEdge != null ? artEdge : '50%', top: '50%' }}
            min={LAYOUT_LIMITS.articleRatio.min}
            max={LAYOUT_LIMITS.articleRatio.max}
            value={effRatio}
            toValue={(ev, box, start) => {
              const availW = Math.max(1, box.width - 20 - layout.chatWidth)
              return start.value + ((ev.clientX - start.clientX) / availW) * 100
            }}
            onChange={(ratio) => { onDragging(true); setLiveLayout(s => ({ ...(s ?? {}), articleRatio: Math.round(ratio) })); commitLayout({ articleRatio: Math.round(ratio) }) }}
            onCommit={() => { onDragging(false); setLiveLayout(s => ({ ...s, articleRatio: undefined })); setArtEdge(null) }}
          />
        </>
      ) : null}
      {viewing ? <Viewer item={item} target={viewing} onChange={setViewing} onClose={() => setViewing(null)} /> : null}
      {deleteAsk ? (
        // 删除含合并素材的主灵感：警告级联删除 + 确认/取消两钮（释放通道只在素材库弹窗，这里没有「释放为灵感」）
        <Dialog title={t('是否删除？')} onClose={() => setDeleteAsk(null)} width={400}>
          <p className="md-muted" style={{ margin: '2px 0 14px', lineHeight: '20px' }}>{t('《{title}》素材库里的 {n} 条已合并灵感会一起删除，不可恢复。', { title: deleteAsk.item.title.slice(0, 16), n: deleteAsk.snapshots.length })}</p>
          <div className="md-form-foot" style={{ marginTop: 0 }}>
            <span style={{ flex: 1 }} />
            <button type="button" className="md-btn" onClick={() => setDeleteAsk(null)}>{t('取消')}</button>
            <button type="button" className="md-btn is-danger" onClick={() => {
              dispatchOps([{ op: 'delete_item', id: deleteAsk.item.id }], { label: t('删除《{title}》', { title: deleteAsk.item.title.slice(0, 10) }) })
              setDeleteAsk(null)
              closeItem()
            }}>{t('全部删除')}</button>
          </div>
        </Dialog>
      ) : null}
    </div>
  )
}

// 快照有效性：新形态 = 全量 item 字段 + mergedAt；旧实验遗留 {id,title,at,images,kind} 无 mergedAt，跳过。
const isSnapshotValid = m => m && typeof m.id === 'string' && typeof m.title === 'string' && typeof m.body === 'string' && typeof m.mergedAt === 'string'
const validSnapshots = item => (Array.isArray(item?.merges) ? item.merges.filter(isSnapshotValid) : [])

/** 素材库弹窗：主灵感已合并的灵感快照，可逐张拆出回画布。 */
function MaterialLibrary() {
  const library = useDesk(s => s.library)
  const running = useDesk(s => s.state?.items.find(i => i.id === s.library?.itemId)?.production?.status === 'running')
  const item = useDesk(s => s.state?.items.find(i => i.id === s.library?.itemId))
  const snapshots = React.useMemo(() => validSnapshots(item).slice().sort((a, b) => String(a.mergedAt).localeCompare(String(b.mergedAt))), [item])
  const [expanded, setExpanded] = React.useState(null)
  const [hoverId, setHoverId] = React.useState(null)
  const [viewSnap, setViewSnap] = React.useState(null)
  const [removeAsk, setRemoveAsk] = React.useState(null)
  // 条目被删/撤销掉时自动关闭；换条目时收起预览
  React.useEffect(() => { if (library && !item) setDesk({ library: null }) }, [library, item])
  React.useEffect(() => setExpanded(null), [library?.itemId])
  // 拆空了就没有可看的内容，自动收掉
  React.useEffect(() => { if (library && item && snapshots.length === 0) setDesk({ library: null }) }, [library, item, snapshots.length])
  if (!library || !item) return null
  // 关闭分层：预览开着先收预览，再收移除确认，然后收展开，最后关弹窗。Esc/遮罩/✕ 都汇到 Dialog 的 onClose，一处管齐。
  const close = () => {
    if (viewSnap) { setViewSnap(null); return }
    if (removeAsk) { setRemoveAsk(null); return }
    if (expanded) { setExpanded(null); return }
    setDesk({ library: null })
  }
  const host = (url) => {
    try { return new URL(url).hostname.replace(/^www\./, '') } catch { return null }
  }
  return (
    <Dialog title={t('素材库')} onClose={close} width="min(65vw, 1400px)">
      <div className="md-lib md-lib-wide">
        <div className="md-wall md-lib-wall">
          {/* 主灵感（原素材）固定墙首；并入快照按 mergedAt 升序跟随 */}
          {(() => {
            const self = item
            const isOpen = expanded === self.id
            const src = self.media?.src
            const previewable = self.kind === 'image' || self.kind === 'video'
            return (
              <div className="md-wall-cell">
              <article
                className={`md-card kind-${self.kind ?? 'note'} md-lib-card is-main ${isOpen ? 'is-open' : ''}`}
                data-main-label={t('主灵感')}
                onPointerEnter={() => setHoverId(self.id)}
                onPointerLeave={() => setHoverId(null)}
                onClick={() => setExpanded(open => (open === self.id ? null : self.id))}
              >
                {previewable && src ? (
                  <div className="md-card-media" onClick={e => { e.stopPropagation(); setViewSnap(self) }}>
                    <Media item={self} autoPlay={hoverId === self.id} />
                    {self.kind === 'video' ? <span className="md-card-play"><Icon name="play" size={12} fill /></span> : null}
                  </div>
                ) : null}
                {self.kind === 'quote' ? (
                  <div className={`md-card-quote md-lib-quote ${isOpen ? 'is-full' : ''}`}>{self.title}</div>
                ) : self.kind === 'note' ? (
                  <div className="md-card-note">
                    <h3>{self.title}</h3>
                    {self.body ? <p className={isOpen ? 'is-full' : ''}>{self.body}</p> : null}
                  </div>
                ) : (
                  <div className="md-card-caption"><h3>{self.title}</h3></div>
                )}
                <footer className="md-card-foot">
                  <span className={`md-dot status-${self.status ?? 'idea'}`} />
                  <span className="md-card-source">{self.kind === 'web' && self.url ? host(self.url) : self.source || t(KIND_LABEL[self.kind] ?? '笔记')}</span>
                  <span className="md-lib-when">{t('主灵感')}</span>
                </footer>
              </article>
              </div>
            )
          })()}
          {snapshots.map((m) => {
            const isOpen = expanded === m.id
            const src = m.media?.src
            const previewable = m.kind === 'image' || m.kind === 'video'
            return (
              <div key={m.id} className="md-wall-cell">
              <article
                className={`md-card kind-${m.kind ?? 'note'} md-lib-card ${isOpen ? 'is-open' : ''}`}
                onPointerEnter={() => setHoverId(m.id)}
                onPointerLeave={() => setHoverId(null)}
                onClick={() => setExpanded(open => (open === m.id ? null : m.id))}
              >
                <div className="md-lib-top">
                  <span className="md-lib-out-icon" title={running ? undefined : t('拆出')} aria-label={t('拆出')}>
                    <IconButton icon="trash" label={t('拆出')} disabled={running} onClick={(event) => {
                      event.stopPropagation()
                      // 释放=仅拆回画布（unmerge）；删除=彻底丢弃（unmerge+delete_item）——Dialog 自渲染两按钮，无取消钮，× 即取消（T01 用户追加，2026-12-09）
                      setRemoveAsk(m)
                    }} />
                  </span>
                </div>
                {previewable && src ? (
                  // 媒体区直接复用灵感墙的 Media 组件（视频悬浮播放/断链兜底/宽高比内置）——快照字段与 item.media 同形
                  <div className="md-card-media" onClick={e => { e.stopPropagation(); setViewSnap(m) }}>
                    <Media item={m} autoPlay={hoverId === m.id} />
                    {m.kind === 'video' ? <span className="md-card-play"><Icon name="play" size={12} fill /></span> : null}
                  </div>
                ) : null}
                {m.kind === 'quote' ? (
                  // 金句卡：与灵感墙同款衬线大字（md-card-quote），收起时限高滚动，展开全文
                  <div className={`md-card-quote md-lib-quote ${isOpen ? 'is-full' : ''}`}>{m.title}</div>
                ) : m.kind === 'note' ? (
                  <div className="md-card-note">
                    <h3>{m.title}</h3>
                    {m.body ? <p className={isOpen ? 'is-full' : ''}>{m.body}</p> : null}
                  </div>
                ) : (
                  <div className="md-card-caption"><h3>{m.title}</h3></div>
                )}
                <footer className="md-card-foot">
                  <span className="md-dot status-idea" />
                  <span className="md-card-source">{m.kind === 'web' && m.url ? host(m.url) : m.source || t(KIND_LABEL[m.kind] ?? '笔记')}</span>
                  <span className="md-lib-when">{fmtDate(m.mergedAt)}{t('并入')}</span>
                </footer>
              </article>
              </div>
            )
          })}
        </div>
        {viewSnap ? (
          // 素材库全屏查看：单张图片。复用 .md-viewer 现有样式（快照无 production，只取其 image 层与文本层）
          <div className="md-viewer md-lib-viewer" onClick={() => setViewSnap(null)}>
            <div className="md-viewer-card" onClick={e => e.stopPropagation()}>
              <span className="md-lib-viewer-close"><IconButton icon="close" label={t('关闭')} onClick={() => setViewSnap(null)} /></span>
              <div className="md-viewer-image">
                {viewSnap.kind === 'video'
                  ? <video className="md-media" src={viewSnap.media?.src} controls autoPlay playsInline style={{ maxWidth: '100%', maxHeight: '100%' }} />
                  : <img src={viewSnap.media?.src} alt={viewSnap.title} referrerPolicy="no-referrer" />}
              </div>
              <footer>
                <div className="md-viewer-text"><b>{viewSnap.title}</b>{viewSnap.mergedAt ? <span>{fmtDate(viewSnap.mergedAt)}{t('并入')}</span> : null}</div>
              </footer>
            </div>
          </div>
        ) : null}
        {removeAsk ? (
          // 移除确认：Dialog 裸渲染两按钮并排（释放/删除），无「取消」钮——右上 × 与遮罩即取消；标题短句，明细进正文
          <Dialog title={t('是否移除？')} onClose={() => setRemoveAsk(null)} width={400}>
            <p className="md-muted" style={{ margin: '2px 0 14px', lineHeight: '20px' }}>{t('把《{title}》从素材库移除：释放为独立灵感回到画布，还是彻底删除？', { title: removeAsk.title.slice(0, 20) })}</p>
            <div className="md-form-foot" style={{ marginTop: 0 }}>
              <span style={{ flex: 1 }} />
              <button type="button" className="md-btn is-danger" onClick={() => {
                dispatchOps([{ op: 'unmerge', id: item.id, snapshotId: removeAsk.id }, { op: 'delete_item', id: removeAsk.id }], { label: t('删除灵感《{title}》', { title: removeAsk.title.slice(0, 10) }) })
                setRemoveAsk(null)
              }}>{t('删除')}</button>
              <button type="button" className="md-btn is-primary" onClick={() => {
                dispatchOps([{ op: 'unmerge', id: item.id, snapshotId: removeAsk.id }], { label: t('释放灵感') })
                setRemoveAsk(null)
              }}>{t('释放为灵感')}</button>
            </div>
          </Dialog>
        ) : null}
      </div>
    </Dialog>
  )
}

const DONE_SUGGESTIONS = ['标题再短一点', '语气轻松一点', '开场再抓人一点', '封面大字更有冲击力']

// ===== T02 自由布局：三条分隔线握把（设计见 features/T02-自由布局/DESIGN.md §2）=====
const LAYOUT_LIMITS = {
  chatWidth: { min: 240, max: 480, fallback: 320 },
  heroHeight: { min: 120, max: 400, fallback: 200 },   // 存储上限；运行时再 clamp 到稿面 50%
  articleRatio: { min: 30, max: 70, fallback: 51 },
}
const clampLayoutValue = (kind, v) => {
  const { min, max, fallback } = LAYOUT_LIMITS[kind]
  const n = Number(v)
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback
}

/** 单条分隔线握把：命中区 + 可视条。拖拽中实时 onChange（调用方即时渲染），松手 onCommit 落盘。
 *  container：坐标参照容器（chat 线用 .md-studio，hero/article 线用 .md-sheet）；
 *  toValue(ev, box, start)：把指针事件换算成业务值。start = { value, clientX, clientY }（按下瞬间快照）——
 *  一律用「起点值 + 指针位移」纯差分，禁止逐帧读 DOM 重算（布局随拖动变化会累积漂移，T02 实测教训）。 */
function Resizer({ kind = 'v', container = '.md-studio', style, min, max, value, toValue, onChange, onCommit }) {
  const [active, setActive] = React.useState(false)
  const [atLimit, setAtLimit] = React.useState(false)
  const ref = React.useRef(null)

  const begin = (event) => {
    event.preventDefault()
    const el = ref.current
    if (!el) return
    try { el.setPointerCapture(event.pointerId) } catch { /* 合成事件无活动指针时忽略（真实鼠标总是可用） */ }
    const box = el.closest(container).getBoundingClientRect()
    const start = { value, clientX: event.clientX, clientY: event.clientY }
    setActive(true)
    const move = (ev) => {
      const raw = toValue ? toValue(ev, box, start) : (kind === 'h'
        ? start.value + (ev.clientY - start.clientY)
        : start.value + (ev.clientX - start.clientX))
      const clamped = Math.min(max, Math.max(min, raw))
      setAtLimit(raw !== clamped)
      onChange(clamped)
    }
    const up = () => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', up)
      setActive(false)
      setAtLimit(false)
      onCommit?.()
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  }

  return (
    <span
      ref={ref}
      role="separator"
      aria-orientation={kind === 'h' ? 'horizontal' : 'vertical'}
      className={`md-resizer ${kind === 'h' ? 'is-h' : 'is-v'} ${active ? 'is-active' : ''} ${atLimit ? 'at-limit' : ''}`}
      style={style}
      onPointerDown={begin}
    >
      <span className="md-resizer-bar" />
    </span>
  )
}

export function Studio() {
  const id = useDesk(s => s.focusId)
  const item = useDesk(s => s.state?.items.find(i => i.id === s.focusId))
  const origin = useDesk(s => s.sheetOrigin)
  const live = useDesk(s => s.live[s.focusId])
  const settings = useDesk(s => s.settings)
  const chatOpen = useDesk(s => s.studioDock)
  const ref = React.useRef(null)
  const [dragging, setDragging] = React.useState(false) // 拖拽中禁文本选择
  const layout = settings?.layout ?? {}
  // T02：拖拽中的即时本地值（settings 落盘有 500ms 防抖，拖动跟随靠它——T01 教训：防抖值不能当渲染源）
  const [liveLayout, setLiveLayout] = React.useState(null) // 拖拽中 { chatWidth?/heroHeight?/articleRatio? }，松手后清空
  const eff = { ...layout, ...(liveLayout ?? {}) }
  const chatWidth = clampLayoutValue('chatWidth', eff.chatWidth)
  const heroHeight = clampLayoutValue('heroHeight', eff.heroHeight)
  const articleRatio = clampLayoutValue('articleRatio', eff.articleRatio)
  const production = item?.production
  const running = production?.status === 'running'
  const watching = running || [production?.cover, ...(production?.images ?? []), ...(production?.shots ?? [])].some(isBusy)

  React.useEffect(() => {
    if (id && watching) return watchProduction(id)
    return undefined
  }, [id, watching])

  // 从卡片的位置展开成整个工作区
  React.useLayoutEffect(() => {
    const el = ref.current
    if (!id || !el || reducedMotion()) return
    if (origin) {
      const box = el.getBoundingClientRect()
      const inset = `inset(${origin.y - box.top}px ${box.right - origin.x - origin.w}px ${box.bottom - origin.y - origin.h}px ${origin.x - box.left}px round 20px)`
      el.animate([{ clipPath: inset }, { clipPath: 'inset(0px 0px 0px 0px round 0px)' }], { duration: SPRING_SOFT.duration, easing: SPRING_SOFT.easing })
    } else {
      el.animate([{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'none' }], { duration: 320, easing: 'ease-out' })
    }
    // 只在切换灵感时播放
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  React.useEffect(() => {
    if (!id) return undefined
    const onKey = (event) => {
      // 有格子放大或大图打开时，Esc 只收回它们
      if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('.md-tile.is-open,.md-viewer') && !/^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName)) closeItem()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [id])

  // 打开的这条被删掉或撤销掉时，退回灵感墙，不留空白页
  React.useEffect(() => { if (id && !item) closeItem() }, [id, item])
  // T02 布局落盘防抖器（实例级，避免每次渲染重建定时器丢失待提交值）
  const commitTimer = React.useRef(null)
  const commitLayout = React.useCallback((patch) => {
    clearTimeout(commitTimer.current)
    commitTimer.current = setTimeout(() => saveLayout(patch), 500)
  }, [])
  if (!item) return null
  return (
    <div className={`md-studio ${chatOpen ? 'chat-open' : ''} ${dragging ? 'is-resizing' : ''}`} ref={ref} role="dialog" aria-label={t('灵感')}>
      <div className="md-studio-chat" style={{ width: chatWidth }}>
        <ChatPanel
          itemId={item.id}
          head={(
            <>
              <IconButton icon="chevL" label={t('返回灵感')} onClick={closeItem} />
              <h2>{t('成稿')}</h2>
            </>
          )}
          top={<IdeaCard item={item} live={live} settings={settings} />}
          suggestions={production?.status === 'done' ? DONE_SUGGESTIONS.map(row => t(row)) : []}
          placeholder={running ? t('正在成稿，马上就好') : production?.status === 'done' ? t('想怎么改，直接说') : t('补充点想法，或者直接说要什么')}
          disabled={running}
          intro={false}
        />
      </div>
      <button type="button" className="md-chat-toggle" aria-label={t('打开对话')} onClick={() => setDesk(s => ({ studioDock: !s.studioDock }))}><Icon name="chat" size={16} /></button>
      {/* T02 左竖线握把：对话栏宽度（右拖=变宽）。坐标相对 Studio 根 */}
      <Resizer
        kind="v"
        style={{ left: chatWidth, top: '50%' }}
        min={LAYOUT_LIMITS.chatWidth.min}
        max={LAYOUT_LIMITS.chatWidth.max}
        value={chatWidth}
        onChange={(v) => { setDragging(true); setLiveLayout(s => ({ ...(s ?? {}), chatWidth: Math.round(v) })); commitLayout({ chatWidth: Math.round(v) }) }}
        onCommit={() => { setDragging(false); setLiveLayout(null) }}
      />
      <Sheet key={item.id} item={item} live={live} layout={{ chatWidth, heroHeight, articleRatio }} liveLayout={liveLayout} setLiveLayout={setLiveLayout} onDragging={setDragging} commitLayout={commitLayout} />
      <MaterialLibrary />
    </div>
  )
}

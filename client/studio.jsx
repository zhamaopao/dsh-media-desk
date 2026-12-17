import { AccountAssignment } from './accounts.jsx'
// 点开灵感后的工作区：左边对话，右边是一张稿面。稿面的格子一开始就排好，同时开工，一点点长满。
import React from 'react'
import { Materials } from './materials.jsx'
import { creationFormat } from '../src/workflow.js'
import { ArticleWorkflow } from './article-workflow.jsx'
import { DeleteContentButton } from './item-actions.jsx'
import { VersionHistory } from './versions.jsx'
import { ChatPanel } from './chat.jsx'
import { SetupGuide } from './connect.jsx'
import { downloadCover } from './cover.js'
import { Media } from './card.jsx'
import { cancelProduce, cancelArticleEditing, closeItem, dispatchOps, isCurrentArticleEditor, monidStatus, publishCollect, regenAsset, releaseArticleEditor, report, revealSaved, runProduce, saveLayout, saveProduced, setArticleEditing, setDesk, toast, touchArticleEditor, undo, uploadFile, useDesk, watchProduction } from './desk.js'
import { plural, t, useLang } from './i18n.js'
import { Dialog, Icon, IconButton } from './ui.jsx'
import { FlagText } from './ui.jsx'
import { EMPTY, KIND_LABEL, SPRING_SNAP, SPRING_SOFT, STYLE_CATEGORIES, fmtDate, fmtWhen, platformChoices, reducedMotion, relativeDay, renderMarkdown, renderXhsArticle, styleIcon, textLength, toLocalInput } from './util.js'

const isBusy = asset => ['pending', 'running'].includes(asset?.status)

function unescapeJson(text) {
  try {
    return JSON.parse(`"${text}"`)
  } catch {
    return text
  }
}

function AutoText({ value, onCommit, className, label, disabled, allowEmpty = false }) {
  const [draft, setDraft] = React.useState(value ?? '')
  const [dirty, setDirty] = React.useState(false)
  const revision = React.useRef(0)
  const submitted = React.useRef(null)
  const ref = React.useRef(null)
  React.useEffect(() => { if (!dirty) setDraft(value ?? '') }, [value, dirty])
  React.useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [draft])
  return (
    <textarea ref={ref} rows={1} aria-label={label} className={className} value={draft} disabled={disabled}
      onChange={e => { revision.current += 1; setDirty(true); setDraft(e.target.value) }} onBlur={async () => {
        if ((!allowEmpty && !draft.trim()) || !dirty) return
        const at = revision.current
        if (submitted.current?.revision === at && submitted.current.pending) return submitted.current.pending
        const intent = { revision: at, text: draft, pending: Promise.resolve(onCommit(draft)) }
        submitted.current = intent
        try {
          const result = await intent.pending
          if (result && !result.errors?.length && result.creativeWriteCurrent !== false && revision.current === at) setDirty(false)
        } finally { intent.pending = null }
      }} />
  )
}

function askAbout(label, text = '') {
  setDesk({ chatQuote: { label, text }, studioDock: true })
}

/** hero 大标题（T03）：展示态旗帜转图；双击进入 textarea 编辑，失焦提交（等价原 AutoText disabled 前/后行为）。 */
function HeroTitle({ title, onCommit }) {
  const [editing, setEditing] = React.useState(false)
  const [draft, setDraft] = React.useState(title)
  React.useEffect(() => setDraft(title), [title])
  if (editing) {
    return (
      <textarea className="md-hero-title" aria-label={t('标题')} value={draft} autoFocus rows={1}
        onChange={e => setDraft(e.target.value)}
        onBlur={() => { setEditing(false); if (draft.trim() && draft !== title) onCommit(draft) }}
        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur() } }} />
    )
  }
  return <h1 className="md-hero-title" title={t('修改标题')} onDoubleClick={() => setEditing(true)}><FlagText text={title} /></h1>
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
        <AutoText className="md-idea-body" label={t('灵感正文')} value={body} disabled={disabled} onCommit={next => dispatchOps([{ op: 'update_item', id: item.id, body: next }], { label: t('修改正文'), silent: true, accountId: item.accountId ?? null })} />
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
function IdeaCard({ item, live, settings, manage, article }) {
  const production = item.production
  const running = production?.status === 'running'
  const styles = useDesk(s => s.state.styles) ?? EMPTY
  const activeId = useDesk(s => item.accountId ? s.allState.accounts.find(a=>a.id===item.accountId)?.defaultStyleId : s.allState.activeStyleId)
  const [draw, setDraw] = React.useState(null)
  React.useEffect(() => setDraw(null), [item.id])
  // 单次选择优先，其次沿用这条成稿上次的选择，最后取设置里的默认值
  const withImages = draw ?? (production?.withImages !== undefined ? production.withImages : settings?.generateImages !== false)
  const canStart = !article && (!production || !['running', 'done'].includes(production.status))
  const format = useDesk(s => s.allState.accounts.find(a => a.id === item.accountId)?.draftFormat ?? s.state.draftFormat) === 'article' ? 'article' : 'script'
  return (
    <div className="md-idea-card">
      <span className="md-idea-label">{t('灵感')} · {fmtDate(item.createdAt)}</span>
      <AutoText className="md-idea-text" label={t('灵感')} value={item.title} disabled={running} onCommit={title => dispatchOps([{ op: 'update_item', id: item.id, title }], { label: t('修改灵感'), silent: true, accountId: item.accountId ?? null })} />
      <AccountAssignment item={item} />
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
      <details className="md-subideas">
        <summary>{t('子灵感（每行一条）')}{item.subIdeas ? ' · ' + item.subIdeas.split('\n').filter(s => s.trim()).length : ''}</summary>
        <AutoText allowEmpty className="md-idea-body" label={t('子灵感（每行一条）')} value={item.subIdeas} disabled={running}
          onCommit={subIdeas => dispatchOps([{ op: 'update_item', id: item.id, subIdeas }], { silent: true })} />
      </details>
      {!running ? <>
        <label className="md-style-pick">
          <span>{t('目标平台')}</span>
          <select aria-label={t('目标平台')} disabled={Boolean(item.accountId)} value={item.platform ?? ''} onChange={e => dispatchOps([{ op: 'update_item', id: item.id, platform: e.target.value || null }], { silent: true })}>
            <option value="">{t('不指定平台')}</option>
            {platformChoices().map(p => <option key={p} value={p}>{t(p)}</option>)}
          </select>
        </label>
        <div className="md-material-actions">
          <button type="button" className="md-btn" onClick={() => manage('pictures')}>{t('自带图片')}{Object.keys(item.originals ?? {}).length ? ' · ' + Object.keys(item.originals).length : ''}</button>
          <button type="button" className="md-btn" onClick={() => manage('versions')}>{t('新建平台版本')}</button>
        </div>
      </> : null}
      {!running ? (
        <label className="md-style-pick is-follow">
          <span>{t('风格')}</span>
          <select aria-label={t('风格')} value={activeId ?? ''} onChange={e => dispatchOps([{ op: 'set_style', id: e.target.value || null, ...(item.accountId?{accountId:item.accountId}:{}) }], { label: t('切换风格'), silent: true, accountId:item.accountId??undefined })}>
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
function Poster({ production, item, onOpen, onRetry, onPickImage }) {
  // T05 改动2：显式指定的主图（coverSrc）优先于流水线封面；指定主图不叠大字（拍板 D）。
  // 上游 2.9.0 的本机原图（item.originals.cover）作为最初回退位接入
  const picked = production?.coverSrc
  const src = picked ?? item.originals?.cover ?? production?.cover?.src ?? (!production ? item.media?.poster ?? (item.media?.src && item.kind !== 'video' ? item.media.src : null) : null)
  const text = (picked || item.originals?.cover) ? '' : production?.stage === 'brief' ? '' : production?.coverText || production?.title || ''
  const status = production?.cover?.status ?? 'idle'
  return (
    <div className={`md-poster ${src ? '' : 'is-type'}`} data-status={status} onClick={src ? onOpen : undefined} role={src ? 'button' : undefined}>
      {src ? <img key={src} src={src} alt={picked ? t('主图') : t('视频封面')} draggable={false} /> : null}
      {text ? <b>{text}</b> : null}
      {onPickImage ? (
        // T05 改动2：文章态悬浮浮现选图钮（拍板：与发布图片统一悬浮式交互）
        <span className="md-img-hover-tools">
          <button type="button" className="md-img-tool" title={t('选图')} aria-label={t('选图')} onClick={(event) => { event.stopPropagation(); onPickImage() }}><Icon name="image" size={13} /></button>
        </span>
      ) : null}
      {onRetry && ['failed', 'skipped'].includes(status) ? <button type="button" className="md-plate-failed" title={production?.cover?.error} onClick={(event) => { event.stopPropagation(); onRetry() }}><Icon name="refresh" size={12} />{status === 'failed' ? t('封面没画成，重画') : t('画封面')}</button> : null}
    </div>
  )
}

function Stat({ icon, value, unit }) {
  return <span className="md-hero-stat"><Icon name={icon} size={13} /><b>{value}</b>{unit}</span>
}


// ===== T04 小红书发布预览 =====
// 箭头 SVG（官方 path 原样抄写，右向；左钮 CSS scaleX(-1) 镜像）
const XHS_ARROW = "M9.66701 7.82305L5.5475 3.81202C5.28313 3.55576 5.27656 3.1337 5.53282 2.86933C5.78909 2.60496 6.21115 2.59839 6.47552 2.85465L11.0227 7.2811C11.4281 7.67404 11.4381 8.3212 11.0452 8.72657C11.0341 8.73793 11.0341 8.73793 11.0227 8.74907L6.46417 13.1439C6.1998 13.4002 5.77774 13.3936 5.52148 13.1292C5.26521 12.8648 5.27178 12.4428 5.53615 12.1865L9.66603 8.20611C9.77207 8.10391 9.77518 7.9351 9.67298 7.82906C9.67102 7.82702 9.66903 7.82502 9.66701 7.82305Z"

/** 轮播：production 封面+配图（有 src 才进）；左右箭头 hover 显示、页码角标、圆点分页 */
function XhsSwiper({ assets }) {
  const [idx, setIdx] = React.useState(0)
  const n = assets.length
  return (
    <div className="md-xhs-swiper">
      <span className="md-xhs-pageidx">{idx + 1}/{n}</span>
      {n > 1 ? <button className="md-xhs-arrow is-l" aria-label={t('上一张')} onClick={() => setIdx(i => (i - 1 + n) % n)}><span className="icon-outer"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path d={XHS_ARROW} fill="currentColor"/></svg></span></button> : null}
      <div className="md-xhs-track" style={{ width: `${n * 100}%`, transform: `translateX(-${(idx * 100) / n}%)` }}>
        {assets.map((a, i) => (
          <div key={i} className="md-xhs-slide" style={{ width: `${100 / n}%` }}>
            {a?.src ? <img src={a.src} alt="" draggable={false} /> : null}
          </div>
        ))}
      </div>
      {n > 1 ? <button className="md-xhs-arrow is-r" aria-label={t('下一张')} onClick={() => setIdx(i => (i + 1) % n)}><span className="icon-outer"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path d={XHS_ARROW} fill="currentColor"/></svg></span></button> : null}
      {n > 1 ? <div className="md-xhs-dots">{assets.map((_, i) => <i key={i} className={i === idx ? 'is-on' : ''} />)}</div> : null}
    </div>
  )
}

/** 封面预览 tab：左列[我的卡(图1)+占位×2] 右列[占位×3]——源 .left/.right 双列独立布局 */
function XhsCoverFeed({ production }) {
  const coverSrc = (production?.shots ?? []).slice().sort((a, b) => (a.no ?? 0) - (b.no ?? 0)).find(s => s?.src)?.src  // 分镜第一张（用户拍板）
  const placeholders = ['示例笔记标题2', '示例笔记标题4', '示例笔记标题1', '示例笔记标题3', '示例笔记标题5']
  const card = (title, src, mine) => (
    <div className="md-xhs-feedcard" key={title}>
      {src ? <img className="cover" src={src} alt="" draggable={false} /> : <div className="cover" />}
      <div className="md-xhs-feedcard-title">{mine ? <FlagText text={title} /> : title}</div>
      <div className="md-xhs-feedcard-author">
        <img className={`avatar ${mine ? 'is-mine' : ''}`} src={mine ? 'media-desk/assets/t04-avatar.jpg' : 'https://picasso-static.xiaohongshu.com/fe-platform/6544a4b19792523b3a9c97aa0fec738f821381cf.png'} alt="" draggable={false} />
        <span>{mine ? '当个事儿办' : '用户名'}</span>
        <span className="md-xhs-feedcard-likes"><svg viewBox="0 0 24 24"><path d="M12 21s-7.5-4.9-9.8-9.2C.7 8.6 2.7 5 6.2 5c2 0 3.4 1 4.3 2.4h3c.9-1.4 2.3-2.4 4.3-2.4 3.5 0 5.5 3.6 4 6.8C19.5 16.1 12 21 12 21z"/></svg>0</span>
      </div>
    </div>
  )
  const myTitle = production?.title ?? ''
  return (
    <div className="md-xhs-feed">
      <div className="md-xhs-feedcol">
        {card(myTitle, coverSrc, true)}
        {card(placeholders[0])}
        {card(placeholders[1])}
      </div>
      <div className="md-xhs-feedcol">
        {card(placeholders[2])}
        {card(placeholders[3])}
        {card(placeholders[4])}
      </div>
    </div>
  )
}

/** 发布预览弹窗（T04）：tab 切换（笔记/封面）+ 手机壳。只读，Esc/遮罩/× 关闭 */
function XhsPreviewDialog({ item, onClose }) {
  const [tab, setTab] = React.useState('note')
  const production = item.production
  // 轮播图源 = 分镜（shots）图片按 no 顺序（用户拍板：显示分镜里的图，按顺序）
  const assets = (production?.shots ?? [])
    .slice()
    .sort((a, b) => (a.no ?? 0) - (b.no ?? 0))
    .filter(s => s?.src)
    .map(s => ({ src: s.src }))
  const slides = assets.length ? assets : [null]
  const finished = production?.finishedAt ? relativeDay(production.finishedAt) : t('刚刚')
  return (
    <Dialog title={t('发布预览')} onClose={onClose} width={900}>
      <div className="md-xhs-preview">
        <div className="md-xhs-tabs md-format-seg" role="tablist" aria-label={t('发布预览')}>
          <button type="button" role="tab" aria-selected={tab === 'note'} className={tab === 'note' ? 'is-on' : ''} onClick={() => setTab('note')}>{t('笔记预览')}</button>
          <button type="button" role="tab" aria-selected={tab === 'cover'} className={tab === 'cover' ? 'is-on' : ''} onClick={() => setTab('cover')}>{t('封面预览')}</button>
        </div>
        <div className="md-xhs-phone">
          {tab === 'note' ? (
            <React.Fragment>
              <div className="md-xhs-phonetop" />
              <div className="md-xhs-author">
                <img className="md-xhs-avatar" src="media-desk/assets/t04-avatar.jpg" alt="" draggable={false} />
                <span className="md-xhs-nickname">当个事儿办</span>
              </div>
              <div className="md-xhs-scroll">
                <XhsSwiper assets={slides} />
                <div className="md-xhs-title"><FlagText text={production?.title ?? item.title} /></div>
                <div className="md-xhs-body" dangerouslySetInnerHTML={{ __html: renderXhsArticle(production?.article ?? '') }} />
                <div className="md-xhs-meta">
                  <span>{t('编辑于')} {finished}</span>
                  <span className="md-xhs-decl"><span>&nbsp;&nbsp;{t('已声明原创')}</span><svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M9.66701 7.82305L5.5475 3.81202C5.28313 3.55576 5.27656 3.1337 5.53282 2.86933C5.78909 2.60496 6.21115 2.59839 6.47552 2.85465L11.0227 7.2811C11.4281 7.67404 11.4381 8.3212 11.0452 8.72657C11.0341 8.73793 11.0341 8.73793 11.0227 8.74907L6.46417 13.1439C6.1998 13.4002 5.77774 13.3936 5.52148 13.1292C5.26521 12.8648 5.27178 12.4428 5.53615 12.1865L9.66603 8.20611C9.77207 8.10391 9.77518 7.9351 9.67298 7.82906C9.67102 7.82702 9.66903 7.82502 9.66701 7.82305Z" fill="currentColor"/></svg></span>
                </div>
                <div className="md-xhs-inputrow"><img className="md-xhs-avatar" src="media-desk/assets/t04-avatar.jpg" alt="" draggable={false} /></div>
                <div className="md-xhs-empty" />
              </div>
              <div className="md-xhs-tabbar" />
            </React.Fragment>
          ) : (
            <React.Fragment>
              <div className="md-xhs-appnav" />
              <XhsCoverFeed production={production} />
              <div className="md-xhs-tabbar2" />
            </React.Fragment>
          )}
        </div>
      </div>
    </Dialog>
  )
}

/** 主视觉：渐变底、大标题、数字，右边是视频封面和配图的拼贴。 */
function HeroTile({ item, live, onView, onDeleteAsk, style, heroRef, onPreview }) {
  const settings = useDesk(s => s.settings)
  const canUndo = useDesk(s => s.canUndo)
  const production = item.production
  const running = production?.status === 'running'
  // 预览钮跟随当前体裁选择（draftFormat，用户拍板 2026-12-11：切到脚本预览钮立即消失，不用成稿快照的 production.format）
  const chosenFormat = useDesk(s => s.allState.accounts.find(a => a.id === item.accountId)?.draftFormat ?? s.allState.draftFormat) === 'article' ? 'article' : 'script'
  const liveTitle = production?.stage === 'brief' && live?.title ? unescapeJson(live.title) : null
  const title = liveTitle ?? production?.title ?? item.title
  const words = textLength(production?.article || live?.text || '')
  const shots = production?.shots ?? []
  const seconds = shots.reduce((sum, shot) => sum + (shot.seconds ?? 0), 0)
  const images = production?.images ?? []
  const done = production?.status === 'done'
  const isArticle = chosenFormat === 'article'
  // T05 改动1：文章态统计 = 字 + 发布图片数（shots 挂图数，与发布图片卡一致，拍板 2026-12-11）
  const shotPics = shots.filter(s => s?.src).length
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
        { name: 'note', label: t('重新成稿会消耗模型额度，已上传的原图将保留。'), type: 'hidden' },
        { name: 'withImages', label: t('同时生成封面、配图和分镜图'), type: 'checkbox' },
      ],
      onSubmit: values => runProduce(item.id, { withImages: values.withImages !== false }),
    },
  })
  const figures = images.length ? images : [null, null].slice(0, settings?.imageCount ?? 2)
  return (
    <section ref={heroRef} className={`md-tile md-tile-hero ${running ? 'is-running' : ''}`} style={style}>
      <div className="md-hero-copy">
        {done ? (
          // T03：完成态标题旗帜转图（Windows Chrome 旗帜 emoji 显示字母对）。可编辑性保留：AutoText 仍是编辑通道——
          // 加「编辑」入口在标题行尾会破坏 hero 布局；保持原 AutoText 的 disabled={!done} 语义不变，这里换成等价只读展示 + 双击临时回 textarea 编辑
          <HeroTitle title={title} onCommit={next => dispatchOps([{ op: 'update_production', id: item.id, title: next }], { label: t('修改标题'), silent: true, accountId: item.accountId ?? null })} />
        ) : (
          <AutoText className={`md-hero-title ${production ? '' : 'is-idle'}`} label={t('标题')} value={title} onCommit={next => dispatchOps([{ op: 'update_production', id: item.id, title: next }], { label: t('修改标题'), silent: true, accountId: item.accountId ?? null })} />
        )}
        <div className="md-hero-stats">
          {words ? <Stat icon="pen" value={words} unit={t('字', { s: plural(words, '', 's') })} /> : null}
          {isArticle ? (
            // T05 改动1：文章态只留 字 + 发布图片数
            shotPics ? <Stat icon="image" value={shotPics} unit={t('图', { s: plural(shotPics, '', 's') })} /> : null
          ) : (
            <React.Fragment>
              {shots.length ? <Stat icon="film" value={shots.length} unit={t('镜', { s: plural(shots.length, '', 's') })} /> : null}
              {seconds ? <Stat icon="clock" value={seconds} unit={t('秒')} /> : null}
              {pictures ? <Stat icon="image" value={pictures} unit={t('张图', { s: plural(pictures, '', 's') })} /> : null}
            </React.Fragment>
          )}
        </div>
        {done ? (
          <div className="md-hero-actions">
            <button type="button" className="md-pill is-primary" onClick={copy}><Icon name="copy" size={14} />{production?.format === 'article' ? t('复制文章') : t('复制脚本')}</button>
            <button type="button" className="md-pill" onClick={save} disabled={saving}><Icon name="save" size={14} />{saving ? t('保存中…') : t('保存')}</button>
            {production.cover?.original ? <a className="md-pill" href={production.cover.src} download><Icon name="image" size={14} />{t('下载封面')}</a> :
            <button type="button" className="md-pill" onClick={() => downloadCover({ src: production.cover?.src, text: production.coverText || production.title }, production.title).catch(err => toast(err.message, { error: true }))}><Icon name="image" size={14} />{t('下载封面')}</button>}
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
      <div className={`md-collage ${isArticle ? 'is-solo' : ''}`}>
        <div className="md-collage-main">
          <Poster
            production={production}
            item={item}
            onOpen={() => onView('cover')}
            onRetry={settings?.imageReady && production?.status === 'done' && production.cover ? () => regenAsset(item.id, 'cover') : undefined}
            // T05 改动2：文章态悬浮选图（指定主图 coverSrc；onOpen 在有指定图时仍可查看大图）
            onPickImage={isArticle && done && !running ? () => setDesk({ library: { mode: 'pick-media', itemId: item.id, onPick: src => dispatchOps([{ op: 'update_production', id: item.id, coverSrc: src }], { label: t('指定主图') }) } }) : null}
          />
        </div>
        {/* T05 改动2：文章态只留主图，不渲染侧图（脚本态原样） */}
        {!isArticle && showFigures ? figures.map((image, i) => <div key={i} className={`md-collage-side is-${i}`}><Plate asset={image} alt={image?.caption ?? t('配图 {n}', { n: i + 1 })} onOpen={image?.src ? () => onView(`image:${i}`) : undefined} onRetry={image && settings?.imageReady && production?.status === 'done' ? () => regenAsset(item.id, `image:${i}`) : undefined} /></div>) : null}
      </div>
      <div className="md-hero-corner">
        {canUndo ? <IconButton icon="undo" label={t('撤销上一步')} onClick={undo} /> : null}
        {production?.savedAt ? <IconButton icon="folder" label={t('打开保存的文件夹')} onClick={() => revealSaved(item.id)} /> : null}
        {done ? <IconButton icon="refresh" label={t('重新成稿')} onClick={again} /> : null}
        {done && chosenFormat === 'article' ? <IconButton icon="eye" label={t('预览')} onClick={onPreview} /> : null}
        {/* T08 发布采集（用户拍板 2026-12-16：从 hero 钮区移到标题栏右上角，预览钮后面，统一 link 图标；已有 url 是「更新数据」语义） */}
        {done ? <IconButton icon="link" label={item.url ? t('更新数据') : t('采集发布数据')} onClick={() => setDesk({ collectDialog: item.id })} /> : null}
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
  const isXhs = proseClass.includes('is-article') && !xhsFallbackOn // T03：文章体裁走小红书渲染管线（CDN 失败全局回退）
  const render = isXhs ? renderXhsArticle : renderMarkdown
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
          {/* renderMarkdown/renderXhsArticle 均先转义再替换，模型输出里的 HTML 不会执行 */}
          <div className={proseClass} dangerouslySetInnerHTML={{ __html: render(section.text) }} />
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

export function ArticleTile({ item, live, open, onToggle, onView, tileRef }) {
  const production = item.production
  const running = production?.status === 'running'
  const scroller = React.useRef(null)
  const [editing, setEditing] = React.useState(false)
  const [editor, setEditor] = React.useState(null)
  const [saving, setSaving] = React.useState(false)
  const [picked, setPicked] = React.useState(null)
  const article = production?.article ?? ''
  const [draft, setDraft] = React.useState(article)
  React.useEffect(() => { if (!editing) setDraft(article) }, [article, editing])
  const text = article || (live?.text ?? '').replace(/^\s*#\s+.*\n?/, '')
  const streaming = running && !article
  React.useEffect(() => {
    if (streaming && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight
  }, [text, streaming])
  // 写完之后回到开头，从第一句读起
  React.useEffect(() => {
    if (article && scroller.current) scroller.current.scrollTop = 0
  }, [Boolean(article)]) // eslint-disable-line react-hooks/exhaustive-deps
  React.useEffect(() => () => releaseArticleEditor(editor), [editor])
  const save = async () => {
    if (!isCurrentArticleEditor(editor)) return
    const revision = editor.revision
    if (editor.pendingRevision === revision && editor.pending) return editor.pending
    if (revision > editor.acknowledgedRevision) {
      const pending = dispatchOps([{ op: 'update_production', id: item.id, article: draft }], { label: t('修改文章'), silent: true, accountId: item.accountId ?? null, editorOwner: editor })
      editor.pending = pending; editor.pendingRevision = revision; setSaving(true)
      const result = await pending
      if (editor.pending === pending) { editor.pending = null; if (isCurrentArticleEditor(editor)) setSaving(false) }
      if (!result || result.errors?.length || result.creativeWriteCurrent === false) return
      editor.acknowledgedRevision = Math.max(editor.acknowledgedRevision, revision)
    }
    if (!isCurrentArticleEditor(editor) || editor.revision !== revision) return
    releaseArticleEditor(editor); setEditor(null); setEditing(false)
  }
  const cancel = () => { if (cancelArticleEditing(item.id, editor)) { setDraft(article); setEditing(false); setEditor(null); setSaving(false) } }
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
  // 体裁展示统一跟当前选择（draftFormat）：切到脚本，文章成稿也按脚本世界观显示（用户拍板 2026-12-11）。
  // 上游 2.9.0：draftFormat 支持账号级（item.accountId 对应账号的默认体裁优先）
  const chosen = useDesk(s => s.allState.accounts.find(a => a.id === item.accountId)?.draftFormat ?? s.allState.draftFormat)
  const isArticle = chosen === 'article'
  // T03：表情 CDN 不可达时全局回退纯文本渲染（XhsEmojiGuard 置位）
  const xhsOff = isArticle && xhsFallbackOn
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
            {editing ? <><button type="button" className="md-btn is-small" onMouseDown={event => event.preventDefault()} onClick={save}><Icon name="check" size={13} />{t('完成')}</button><button type="button" className="md-btn is-small" onMouseDown={event => event.preventDefault()} onClick={cancel}>{t('取消')}</button></> : <IconButton icon="edit" label={t('直接修改')} onClick={() => { setEditor(setArticleEditing(item.id, true)); setEditing(true) }} />}
            <IconButton icon="copy" label={isArticle ? t('复制文章') : t('复制脚本')} onClick={copy} />
            <IconButton icon={open ? 'close' : 'expand'} label={open ? t('收起') : t('放大阅读')} onClick={onToggle} />
          </>
        ) : null}
      </header>
      {saving ? <p className="md-article-save-notice" role="status">{t('保存请求仍在处理中；取消编辑不会撤回已发送的保存。')}</p> : null}
      {editing ? (
        <textarea className="md-article-edit" aria-label={name} value={draft} onChange={e => { touchArticleEditor(editor); setDraft(e.target.value) }} onBlur={save} />
      ) : text ? (
        <div className="md-article-scroll" ref={scroller} onMouseUp={onMouseUp} onScroll={() => setPicked(null)}>
          <h1 className="md-article-title"><FlagText text={heading} /></h1>
          {open ? <ArticleBody production={production} text={text} onView={onView} proseClass={proseClass} /> : <div className={proseClass} dangerouslySetInnerHTML={{ __html: (isArticle && !xhsOff ? renderXhsArticle : renderMarkdown)(text) }} />}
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
      {isArticle && !xhsFallbackOn ? (
        // T03 表情图加载失败（CDN 抖动/防盗链升级）→ 哨兵置全局回退，整块重渲为原文本，不破图
        <XhsEmojiGuard />
      ) : null}
      {words && streaming ? <span className="md-tile-foot">{t('{n} 字', { n: words, s: plural(words, '', 's') })}</span> : null}
    </>
  )
}

/** T03 表情图降级哨兵：捕获渲染区里小红书表情图的 error 事件（捕获阶段），
 *  第 2 张失败即判定 CDN 不可用，置全局回退开关——ArticleTile/ArticleBody 据此切回纯文本渲染。 */
let xhsEmojiFailed = 0
let xhsFallbackOn = false
function XhsEmojiGuard() {
  React.useEffect(() => {
    const onErr = (event) => {
      if (!event.target?.classList?.contains('md-xhs-emoji')) return
      xhsEmojiFailed += 1
      if (xhsEmojiFailed >= 2) {
        xhsFallbackOn = true
        setDesk({}) // 广播一次全量订阅者重渲
      }
    }
    window.addEventListener('error', onErr, true)
    return () => window.removeEventListener('error', onErr, true)
  }, [])
  return null
}

function ShotsTile({ item, live, count, open, onToggle, onView }) {
  const imageReady = useDesk(s => s.settings?.imageReady)
  // 体裁跟当前选择：文章语境下分镜卡展示为「发布图片」（用户要求 2026-12-11）
  const isArticle = useDesk(s => s.allState.accounts.find(a => a.id === item.accountId)?.draftFormat ?? s.allState.draftFormat) === 'article'
  const production = item.production
  const running = production?.status === 'running'
  const shots = production?.shots ?? []
  const visuals = live?.visuals ?? []
  // 策划案还在写的时候，分镜说明已经一格一格出现了
  const cells = shots.length ? shots : Array.from({ length: count }, (_, i) => ({ no: i + 1, visual: visuals[i] ? unescapeJson(visuals[i]) : '', status: production?.status === 'running' ? 'pending' : 'idle' }))
  // T05 改动5：编辑态 + 改动6：新增后自动进编辑（拍板 A）；改动4：删除确认（拍板 B）
  const [editing, setEditing] = React.useState(false)
  const [editIndex, setEditIndex] = React.useState(null) // 新增追加后聚焦格
  const [delAsk, setDelAsk] = React.useState(null) // { index, no }
  // T05 用户追加（2026-12-14）：编辑放开到两种体裁——文章态（标题+发布图文案）与脚本态（标题+画面说明+时长）字段不同，入口同在
  const canEdit = production?.status === 'done' && !running
  const pickImage = (index) => setDesk({ library: { mode: 'pick-media', itemId: item.id, onPick: src => dispatchOps([{ op: 'update_production', id: item.id, shotSrc: { index, src } }], { label: t('替换发布图片') }) } })
  const copy = async () => {
    const table = shots.map((s, i) => t('{no}. {shot}｜{sec} 秒\n画面：{visual}\n口播：{voice}', { no: i + 1, shot: t(s.shot), sec: s.seconds, visual: s.visual, voice: s.voice })).join('\n\n')
    await navigator.clipboard.writeText(table)
    toast(t('分镜脚本已复制'))
  }
  const total = shots.reduce((sum, shot) => sum + (shot.seconds ?? 0), 0)
  return (
    <>
      <header className="md-tile-head">
        <h2>{t(isArticle ? '发布图片' : '分镜头脚本')}</h2>
        {total && !isArticle ? <span className="md-tile-meta">{t('约 {n} 秒', { n: total })}</span> : null}
        <span className="md-grow" />
        {canEdit ? (
          <>
            {/* 问题5：与文章卡钮序一致（编辑/复制/放大），新增 + 钮放最左 */}
            <IconButton icon="plus" label={t('新增图片')} disabled={running} onClick={async () => {
              await dispatchOps([{ op: 'add_shot', id: item.id }], { label: t('新增图片') })
              setEditing(true)
              setEditIndex(shots.length) // 追加后的新格 index（add_shot 已入列）
            }} />
            <IconButton icon={editing ? 'check' : 'edit'} label={editing ? t('完成编辑') : t('编辑图片')} onClick={() => { setEditing(on => !on); setEditIndex(null) }} />
          </>
        ) : null}
        {shots.length ? (
          <>
            <IconButton icon="copy" label={t('复制分镜脚本')} onClick={copy} />
            <IconButton icon={open ? 'close' : 'expand'} label={open ? t('收起') : t('放大')} onClick={onToggle} />
          </>
        ) : null}
      </header>
      {/* multicol（columns）需要自然高度才会正确分列——固定高 + overflow 的容器里列会横向溢出。
          外层 .md-shots 只当滚动容器，内层 .md-shots-flow 自然高承載 columns */}
      <div className="md-shots">
        <div className="md-shots-flow">
          {cells.map((shot, index) => (
            <figure key={index} className={`md-shot ${editing && canEdit ? 'md-shot-editing' : ''}`}>
              <div className="md-plate-wrap" style={{ position: 'relative' }}>
                <Plate asset={shot} paper alt={shot.visual} mark={String(shot.no ?? index + 1).padStart(2, '0')} onOpen={shot.src ? () => onView(`shot:${index}`) : undefined} onRetry={imageReady && production?.status === 'done' && shot.prompt !== undefined ? () => regenAsset(item.id, `shot:${index}`) : undefined} />
                {canEdit ? (
                  <span className="md-img-hover-tools">
                    <button type="button" className="md-img-tool" title={t('选图')} aria-label={t('选图')} onClick={() => pickImage(index)}><Icon name="image" size={13} /></button>
                    <button type="button" className="md-img-tool" title={t('删除分镜')} aria-label={t('删除分镜')} onClick={() => setDelAsk({ index, no: shot.no ?? index + 1, title: shot.shot || shot.voice || shot.visual || '' })}><Icon name="close" size={13} /></button>
                  </span>
                ) : null}
              </div>
              <figcaption>
                {/* T05 用户追加：文章态隐藏「· N 秒」（发布图无时长概念），景别列显示不过 t()（编辑后是自由文本） */}
                <span className="md-shot-meta"><b>{String(shot.no ?? index + 1).padStart(2, '0')}</b>{shot.shot ? ` ${isArticle ? shot.shot : t(shot.shot)}${isArticle ? '' : ` · ${t('{n} 秒', { n: shot.seconds })}`}` : ''}</span>
                {editing && canEdit ? (
                  // T05 改动5 + 拍板 A（2026-12-14）：voice 是唯一用户文案（两态都编辑），visual 是纯画图参数（两态隐藏不可编辑）
                  <div className="md-shot-field">
                    <label>{t('标题')}<input type="text" defaultValue={shot.shot ?? ''} onBlur={e => { if (e.target.value !== (shot.shot ?? '')) dispatchOps([{ op: 'update_production', id: item.id, shotText: { index, shot: e.target.value } }], { label: t('修改分镜文案'), silent: true }) }} /></label>
                    <label>{isArticle ? t('发布图文案') : t('口播')}<textarea defaultValue={shot.voice ?? ''} autoFocus={editIndex === index} onBlur={e => { if (e.target.value !== (shot.voice ?? '')) dispatchOps([{ op: 'update_production', id: item.id, shotText: { index, voice: e.target.value } }], { label: t('修改分镜文案'), silent: true }) }} /></label>
                    {!isArticle ? (
                      <label>{t('时长（秒）')}<input type="number" min="1" max="60" defaultValue={shot.seconds ?? 5} onBlur={e => { const n = Math.round(Number(e.target.value)); if (Number.isFinite(n) && n !== (shot.seconds ?? 5)) dispatchOps([{ op: 'update_production', id: item.id, shotText: { index, seconds: n } }], { label: t('修改分镜文案'), silent: true }) }} /></label>
                    ) : null}
                  </div>
                ) : (
                  // 显示模式（拍板 A 修订）：纯 voice——visual 是画面描述，不当文案显示（空口播显占位破折号）
                  <p>{shot.voice || '——'}</p>
                )}
              </figcaption>
            </figure>
          ))}
        </div>
      </div>
      {delAsk ? (
        // T05 改动4：删除分镜确认（拍板 B 要确认）——正文显示要删的分镜信息，用户看清删的是什么
        <Dialog title={t('删除这个分镜？')} onClose={() => setDelAsk(null)} width={400}>
          <p className="md-muted" style={{ margin: '2px 0 14px', lineHeight: '20px' }}>{t('删除分镜 {no}「{title}」及其图片与文案？', { no: String(delAsk.no).padStart(2, '0'), title: (delAsk.title || '').slice(0, 16) || '未命名' })}</p>
          <div className="md-form-foot" style={{ marginTop: 0 }}>
            <span style={{ flex: 1 }} />
            <button type="button" className="md-btn" onClick={() => setDelAsk(null)}>{t('取消')}</button>
            <button type="button" className="md-btn is-danger" onClick={() => {
              dispatchOps([{ op: 'delete_shot', id: item.id, index: delAsk.index }], { label: t('删除分镜 {n}', { n: delAsk.no }) })
              setDelAsk(null)
              setEditIndex(null) // 审查 M6：删除前序格会使聚焦格错位，删除后一律清焦点
            }}>{t('删除')}</button>
          </div>
        </Dialog>
      ) : null}
    </>
  )
}

function assetList(production) {
  return [
    // T05：指定主图（coverSrc）时 cover 目标读它——Viewer 显示的必须是当前主图（审查 C1）
    ...(production?.coverSrc || production?.cover?.src || production?.cover
      ? [{ target: 'cover', asset: { ...(production.cover ?? { status: 'done' }), src: production.coverSrc ?? production.cover?.src }, label: t('视频封面') }] : []),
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
          {imageReady && !current.asset.original ? <button type="button" className="md-pill" disabled={isBusy(current.asset)} onClick={() => regenAsset(item.id, current.target)}><Icon name="refresh" size={13} />{t('重画')}</button> : null}
          {current.asset.src ? <a className="md-pill" href={current.asset.src} download><Icon name="save" size={13} />{t('下载')}</a> : null}
          <IconButton icon="close" label={t('关闭')} onClick={onClose} />
        </footer>
      </div>
    </div>
  )
}

function Sheet({ item, live, layout, onDragging, commitLayout, liveLayout, setLiveLayout, onXhsPreview }) {
  const settings = useDesk(s => s.settings)
  const [open, setOpen] = React.useState(null)
  const [viewing, setViewing] = React.useState(null)
  const [deleteAsk, setDeleteAsk] = React.useState(null)
  const sheetRef = React.useRef(null)
  const [artEdge, setArtEdge] = React.useState(null) // article 格右缘 x（相对 Sheet），握把定位与换算基准
  const [sheetH, setSheetH] = React.useState(null) // Sheet 实测高，hero 动态上限基准
  // hero 动态 max：下排保底 minmax 320 + bento gap 16 + sheet 上下 padding 20 + 余 6 = 362。
  // T02 实测教训：只设 min 没有动态 max，hero 能拖到把下排挤出滚动条
  const heroMax = sheetH ? Math.max(LAYOUT_LIMITS.heroHeight.min, sheetH - 362) : null
  const effHero = Math.min(heroMax ?? Infinity, liveLayout?.heroHeight ?? layout.heroHeight)
  const effRatio = liveLayout?.articleRatio ?? layout.articleRatio
  // 文章占比动态上界：由「分镜列 ≥ minmax 280px」反解。列宽 = (ratio/100)*(bentoW-16)，
  // bentoW = Sheet 实宽（内减右 padding 10）。窗口窄时自动收紧，放不下两列时钳到最小占比。
  const [bentoW, setBentoW] = React.useState(null)
  const ratioMax = React.useMemo(() => {
    if (!bentoW) return null
    const avail = bentoW - 16
    if (avail < 576) return LAYOUT_LIMITS.articleRatio.min
    return Math.max(LAYOUT_LIMITS.articleRatio.min, Math.min(99, Math.round(((avail - 280) / avail) * 100)))
  }, [bentoW])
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

  // T02：article 格右缘实时跟踪（握把动态居中于两格 gap）
  React.useEffect(() => {
    const el = sheetRef.current
    if (!el || typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver(() => {
      const box = el.getBoundingClientRect()
      setSheetH(box.height)
      setBentoW(bento.current?.getBoundingClientRect().width ?? null)
      const artR = articleRef.current?.getBoundingClientRect()
      if (artR) setArtEdge(artR.right - box.left)
    })
    ro.observe(el)
    if (articleRef.current) {
      const box = el.getBoundingClientRect()
      setSheetH(box.height)
      setBentoW(bento.current?.getBoundingClientRect().width ?? null)
      const artR = articleRef.current.getBoundingClientRect()
      setArtEdge(artR.right - box.left)
    }
    return () => ro.disconnect()
  }, [])

  // article 格右缘变化（ratio 拖动/内容变化）时同步握把位置
  React.useLayoutEffect(() => {
    const artR = articleRef.current?.getBoundingClientRect()
    const el = sheetRef.current
    if (artR && el && !open) setArtEdge(artR.right - el.getBoundingClientRect().left)
  }, [effRatio, open, layout.chatWidth])
  // T02 握把锚定：不像素微调——hero 线骑 hero 格底缘 + gap 半，article 线骑 article 格右缘 + gap 半，
  // 都从真实 DOM 实测（布局引擎算出的真值），gap/边距再改也不会偏。居中偏移交给 CSS transform。
  // 入场动画（md-rise translateY 8px）会污染实测——只测 offsetX/Y（transform 不影响 layout rect 的宽高位），
  // 垂直量一律用「offsetTop 链」而不是 getBoundingClientRect：
  const [heroLineY, setHeroLineY] = React.useState(null)
  const [shotsRowBox, setShotsRowBox] = React.useState(null) // article 行 {top,height}，article 线垂直居中用
  React.useLayoutEffect(() => {
    const sheet = sheetRef.current
    const hero = tiles.current.hero
    const art = articleRef.current
    if (!sheet || !hero || !art || open) return
    const GAP = 16 // 与 .md-bento gap 保持一致（单一来源见 styles.css；此处只作锚定用）
    // hero.offsetTop 相对 bento（offsetParent=有 position 的 bento）；bento 相对 sheet 由 padding-top 10 决定
    const bentoTop = bento.current?.offsetTop ?? 10
    setHeroLineY(hero.offsetTop + hero.offsetHeight + GAP / 2 + bentoTop)
    setShotsRowBox({ top: art.offsetTop + bentoTop, height: art.offsetHeight })
  }, [effHero, effRatio, open, layout.chatWidth, item?.id])
  // 窗口变窄时 ratio 超出动态上界：只钳渲染（liveLayout），落盘值保持不动——用户实测 BUG 教训（2026-12-16）：
  // 原实现把钳制值 commitLayout 落盘，导致「缩小窗口再最大化，没动过文章卡片却变窄」——窄窗的临时钳制
  // 污染了用户保存的布局。窗口恢复变宽（effRatio 低于上界）时清掉钳制残留，让渲染回落到落盘值。
  React.useEffect(() => {
    if (ratioMax == null) return
    if (effRatio > ratioMax) {
      setLiveLayout(s => ({ ...(s ?? {}), articleRatio: ratioMax }))
    } else if (liveLayout?.articleRatio != null && layout.articleRatio <= ratioMax) {
      setLiveLayout(s => { const n = { ...s }; delete n.articleRatio; return n })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ratioMax])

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
  // hero 格没有 tile() 包装（直接 <HeroTile style>），ref 单独挂，供握把锚定实测
  const heroTileRef = el => { tiles.current.hero = el }
  return (
    <div className="md-sheet" ref={sheetRef}>
      {/* 上游 2.9.0：脚本路径的版本历史收在 Sheet 顶部（article 路径的版本历史在 md-studio-actions 动作行） */}
      <VersionHistory key={item.id} item={item} />
      <div className={`md-bento ${open ? 'has-open' : ''}`} ref={bento} style={{ gridTemplateRows: `minmax(${effHero}px, auto) minmax(320px, 1fr)`, gridTemplateColumns: `minmax(280px, ${effRatio}fr) minmax(280px, ${100 - effRatio}fr)`, gap: 16 }}>
        <HeroTile item={item} live={live} onView={setViewing} onDeleteAsk={(it, snaps) => setDeleteAsk({ item: it, snapshots: snaps })} style={{ height: '100%' }} heroRef={heroTileRef} onPreview={() => onXhsPreview()} />
        <section {...tile('article')}>
          <ArticleTile item={item} live={live} open={open === 'article'} onToggle={() => toggle('article')} onView={setViewing} tileRef={articleRef} />
        </section>
        <section {...tile('shots')}>
          <ShotsTile item={item} live={live} count={settings?.shotCount ?? 6} open={open === 'shots'} onToggle={() => toggle('shots')} onView={setViewing} />
        </section>
      </div>
      {/* T02 三条握把：expand（has-open）时隐藏；hero/article 线坐标相对 Sheet。min 保底 + 动态 max（Studio/Sheet 实测算出） */}
      {!open && layout ? (
        <>
          {/* 中横线：hero 高度（下拉=hero 变高）。锚定 hero 格底缘实测坐标 + gap 半，CSS transform 居中 */}
          <Resizer
            kind="h"
            container=".md-sheet"
            style={{ top: heroLineY ?? effHero + 18, left: '50%', transform: 'translate(-50%, -50%)' }}
            min={LAYOUT_LIMITS.heroHeight.min}
            max={heroMax}
            value={effHero}
            toValue={(ev, box) => ev.clientY - box.top - 18}
            onChange={(v) => { onDragging(true); setLiveLayout(s => ({ ...(s ?? {}), heroHeight: Math.round(v) })); commitLayout({ heroHeight: Math.round(v) }) }}
            onCommit={() => onDragging(false)}
          />
          {/* 右竖线：文章列占比（左拖=文章变宽）。grid 两列 `${ratio}fr ${100-ratio}fr`。
              水平锚定 article 格右缘实测坐标 + gap 半；垂直锚定 article 行实测中点。transform 居中 */}
          <Resizer
            kind="v"
            container=".md-sheet"
            style={{
              left: artEdge != null ? artEdge + 8 : '50%',
              top: shotsRowBox ? shotsRowBox.top + shotsRowBox.height / 2 : '50%',
              transform: 'translate(-50%, -50%)',
            }}
            min={LAYOUT_LIMITS.articleRatio.min}
            max={ratioMax}
            value={effRatio}
            toValue={(ev, box, start) => {
              const availW = Math.max(1, box.width - 20 - layout.chatWidth)
              return start.value + ((ev.clientX - start.clientX) / availW) * 100
            }}
            onChange={(ratio) => { onDragging(true); setLiveLayout(s => ({ ...(s ?? {}), articleRatio: Math.round(ratio) })); commitLayout({ articleRatio: Math.round(ratio) }) }}
            onCommit={() => onDragging(false)}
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

/** 素材库卡片墙（T05 从 MaterialLibrary 抽出的纯渲染层）：props 进数据、回调出点击，自己不管数据从哪来。
 *  MaterialLibrary（快照模式）与 MediaPickerDialog（选图模式）共用；viewable=false 时点击只有一个语义（不弹全屏）。 */
function LibraryWall({ cards, onCardClick, showTools = false, onRemove = null, removeDisabled = false, viewable = true, footExtra }) {
  const [hoverId, setHoverId] = React.useState(null)
  const [viewSnap, setViewSnap] = React.useState(null)
  const host = (url) => {
    try { return new URL(url).hostname.replace(/^www\./, '') } catch { return null }
  }
  return (
    <div className="md-lib md-lib-wide">
      <div className="md-lib-scroll">
      <div className="md-wall md-lib-wall">
        {cards.map((m) => {
          const isOpen = m.isOpen
          const src = m.media?.src
          const previewable = m.kind === 'image' || m.kind === 'video'
          // T01 定稿：主灵感卡无垃圾桶、无并入时间（标识只在 footer「主灵感」小字一处）
          const toolsOn = showTools && onRemove && !m.isMain
          return (
            <div key={m.id} className="md-wall-cell">
            <article
              className={`md-card kind-${m.kind ?? 'note'} md-lib-card ${m.isMain ? 'is-main' : ''} ${isOpen ? 'is-open' : ''}`}
              onPointerEnter={() => setHoverId(m.id)}
              onPointerLeave={() => setHoverId(null)}
              onClick={() => onCardClick(m)}
            >
              {toolsOn ? (
                <div className="md-lib-top">
                  <span className="md-lib-out-icon" title={removeDisabled ? undefined : t('拆出')} aria-label={t('拆出')}>
                    <IconButton icon="trash" label={t('拆出')} disabled={removeDisabled} onClick={(event) => {
                      event.stopPropagation()
                      // 释放=仅拆回画布（unmerge）；删除=彻底丢弃（unmerge+delete_item）——Dialog 自渲染两按钮，无取消钮，× 即取消（T01 用户追加，2026-12-09）
                      onRemove(m)
                    }} />
                  </span>
                </div>
              ) : null}
              {previewable && src && viewable ? (
                // 媒体区复用灵感墙的 Media 组件（视频悬浮播放/断链兜底/宽高比内置）——快照字段与 item.media 同形
                // 选图模式（viewable=false）媒体区不挂点击——整卡点击=选中，点哪都一样（用户拍板 2026-12-14）
                <div className="md-card-media">
                  <Media item={m} autoPlay={hoverId === m.id} />
                  {m.kind === 'video' ? <span className="md-card-play"><Icon name="play" size={12} fill /></span> : null}
                </div>
              ) : previewable && src ? (
                <div className="md-card-media">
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
                <span className="md-lib-when">{footExtra ? footExtra(m) : m.mergedAt ? `${fmtDate(m.mergedAt)}${t('并入')}` : null}</span>
              </footer>
            </article>
            </div>
          )
        })}
      </div>
      </div>
      {viewSnap && viewable ? (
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
    </div>
  )
}

// 展开态由消费方管理：LibraryWall 不知道 expanded 语义，卡片的 is-open 由调用方在 onCardClick 里决定。
/** 素材库弹窗（快照模式）：主灵感已合并的灵感快照，可逐张拆出回画布。T05 起渲染委托 LibraryWall。 */
function MaterialLibrary() {
  const library = useDesk(s => s.library)
  const running = useDesk(s => s.state?.items.find(i => i.id === s.library?.itemId)?.production?.status === 'running')
  const item = useDesk(s => s.state?.items.find(i => i.id === s.library?.itemId))
  const snapshots = React.useMemo(() => validSnapshots(item).slice().sort((a, b) => String(a.mergedAt).localeCompare(String(b.mergedAt))), [item])
  const [expanded, setExpanded] = React.useState(null)
  const [removeAsk, setRemoveAsk] = React.useState(null)
  // 快照模式才生效（T05 审查修复：pick-media 模式下 snapshots 为空会把选图弹窗误关）
  const isSnapshotMode = !library || library.mode !== 'pick-media'
  // 条目被删/撤销掉时自动关闭；换条目时收起预览
  React.useEffect(() => { if (library && !item) setDesk({ library: null }) }, [library, item])
  React.useEffect(() => setExpanded(null), [library?.itemId])
  // 拆空了就没有可看的内容，自动收掉
  React.useEffect(() => { if (library && item && isSnapshotMode && snapshots.length === 0) setDesk({ library: null }) }, [library, item, isSnapshotMode, snapshots.length])
  if (!library || !item || !isSnapshotMode) return null
  // 关闭分层：移除确认开着先收确认，再收展开，最后关弹窗。Esc/遮罩/✕ 都汇到 Dialog 的 onClose（全屏查看器在 LibraryWall 内部自管）。
  const close = () => {
    if (removeAsk) { setRemoveAsk(null); return }
    if (expanded) { setExpanded(null); return }
    setDesk({ library: null })
  }
  // 主灵感（原素材）固定墙首；并入快照按 mergedAt 升序跟随。isOpen 走卡对象直传（LibraryWall 无状态）。
  const cards = [{ ...item, isMain: true, isOpen: expanded === item.id }, ...snapshots.map(m => ({ ...m, isOpen: expanded === m.id }))]
  return (
    <Dialog title={t('素材库')} onClose={close} width="min(65vw, 1400px)"
      // 问题1：上传钮放弹窗头部右上角、纯图标（与插件 IconButton UI 一致）
      actions={
        <label className="md-lib-upload" title={running ? undefined : t('上传后并入素材库')}>
          <input type="file" accept="image/*,video/*" multiple hidden disabled={running} onChange={async event => {
            const files = [...event.target.files]
            event.target.value = ''
            if (!files.length) return
            for (const file of files) {
              try {
                const { src, kind } = await uploadFile(file)
                const title = file.name.replace(/\.[^.]+$/, '')
                // 用户拍板（2026-12-14）：上传结果 = 外面上传+合并，只记最终结果——add_item silent 无 toast、merge 无 undo 撤销提示
                const result = await dispatchOps([{ op: 'add_item', kind, title, media: { src } }], { label: t('上传并入素材库'), silent: true, undoable: false })
                const newId = result?.receipts?.[0]?.target
                if (newId) await dispatchOps([{ op: 'merge_items', id: item.id, sources: [newId] }], { label: t('上传并入素材库'), silent: true, undoable: false })
                toast(t('已并入素材库'))
              } catch (err) { report(err) }
            }
          }} />
          <Icon name="upload" size={15} />
        </label>
      }>
      <LibraryWall
        cards={cards}
        onCardClick={card => setExpanded(open => (open === card.id ? null : card.id))}
        showTools
        onRemove={card => setRemoveAsk(card)}
        removeDisabled={running}
        viewable
        footExtra={m => (m.isMain ? t('主灵感') : null)}
      />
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
    </Dialog>
  )
}

/** 选图弹窗（T05 选图模式）：**本条素材**（主灵感自身媒体 + 已合并快照）的媒体类，纯选图——无拆出/无上传/无全屏（点击只有一个语义=选中）。
 *  问题2 修正（2026-12-14）：原实现扫全库，语义错——选图是给这条灵感选，范围应与素材库一致。
 *  视频卡选中回传的是封面帧 poster（视频本身当不了 <img> 图源，bug-1 修复）；无 poster 的视频卡跳过。 */
function MediaPickerDialog() {
  const library = useDesk(s => s.library)
  const items = useDesk(s => s.state?.items)
  const item = useDesk(s => s.state?.items.find(i => i.id === s.library?.itemId))
  const cards = React.useMemo(() => {
    const pool = [item, ...validSnapshots(item)].filter(Boolean)
    return pool
      .filter(i => ['image', 'video'].includes(i.kind) && i.media?.src)
      .map(i => ({ ...i, isOpen: false, pickSrc: i.kind === 'video' ? (i.media?.poster ?? null) : i.media?.src }))
      .filter(i => i.pickSrc)
  }, [item])
  if (!library || library.mode !== 'pick-media' || !library.onPick) return null
  return (
    <Dialog title={t('选择图片')} onClose={() => setDesk({ library: null })} width="min(65vw, 1400px)">
      {cards.length ? (
        <LibraryWall cards={cards} onCardClick={card => { library.onPick?.(card.pickSrc); setDesk({ library: null }) }} viewable={false} />
      ) : (
        <p className="md-muted" style={{ padding: '24px 0', textAlign: 'center' }}>{t('本条素材还没有图片，先上传或并入几条。')}</p>
      )}
    </Dialog>
  )
}

// ===== T08 发布采集 =====
// 花费是按 Monid 目录价估的，实际花费以采集结果为准。一期只接小红书（host 端白名单同款正则）。
function detectNote(text) {
  const value = String(text ?? '')
  if (/xiaohongshu\.com|xhslink/i.test(value)) return { platform: '小红书', estimate: '$0.006' }
  return null
}

/** 采集表单（Monid ready 态）：贴作品链接 → publishCollect。条目已有 url 时是「更新数据」语义（预填 + 趋势点说明 + 回顾条）。 */
function CollectForm({ item, status, onClose }) {
  const metrics = useDesk(s => s.state.metrics ?? [])
  const [text, setText] = React.useState(item.url ?? '')
  const [busy, setBusy] = React.useState(false)
  const found = detectNote(text)
  // 上次采集回顾条：该条目 metrics 里 date 最新的一行（首采没有就不显示）
  const last = React.useMemo(() => metrics.filter(m => m.itemId === item.id)
    .slice().sort((a, b) => String(a.date).localeCompare(String(b.date))).pop(), [metrics, item.id])
  const stat = value => (Number.isFinite(value) ? value : '—')
  const submit = async (event) => {
    event.preventDefault()
    setBusy(true)
    const ok = await publishCollect({ itemId: item.id, url: text })
    setBusy(false)
    if (ok) onClose()
  }
  return (
    <form className="md-form" onSubmit={submit}>
      {last ? (
        <div className="md-collect-hint">
          <span>📊 {t('上次采集（{date}）：', { date: fmtDate(last.date) })}
            <span className="md-collect-stats">
              <span>👍 <b>{stat(last.likes)}</b>{t('赞')}</span>
              <span>⭐ <b>{stat(last.saves)}</b>{t('藏')}</span>
              <span>💬 <b>{stat(last.comments)}</b>{t('评')}</span>
              <span>🔁 <b>{stat(last.shares)}</b>{t('分享')}</span>
            </span>
          </span>
        </div>
      ) : null}
      <label className="md-field">
        <span>{item.url ? t('作品链接') : t('已发布作品的链接')}</span>
        <textarea rows={item.url ? 2 : 3} required value={text} onChange={e => setText(e.target.value)}
          placeholder={item.url ? undefined : t('小红书 App 分享出来的文字也可以，会自动提取链接')} />
        <small className={item.url ? 'is-updated-note' : undefined}>{item.url
          ? t('重新采集会追加一条数据记录（趋势点），不会覆盖历史；发布时间保留首次记录。')
          : t('会读取这篇笔记的公开内容与互动数据（赞/藏/评/分享），回填到这条内容并标记为已发布。只能读到公开数据。')}</small>
      </label>
      {found ? (
        <div className="md-collect-hint">🔍 {t('已识别：')}<b>{t(found.platform)}</b> · {t('单次采集约')} <b>{found.estimate}</b>{t('，从 Monid 余额扣除')}</div>
      ) : null}
      <p className="md-setup-foot">{t('链接会发给 Monid 和它的数据服务商。后台才有的数据（如小红书的播放量）读不到。')}</p>
      <div className="md-form-foot">
        <span className="md-monid-balance">{status.balance ? t('Monid 余额 ${value}', { value: status.balance.value.toFixed(2) }) : t('Monid 已连接')}</span>
        <span style={{ flex: 1 }} />
        <button type="button" className="md-btn" onClick={onClose} disabled={busy}>{t('取消')}</button>
        <button type="submit" className="md-btn is-primary" disabled={busy}>
          {busy ? <span className="md-shimmer">{t('正在采集…')}</span>
            : item.url ? (found ? t('更新数据（约 {estimate}）', { estimate: found.estimate }) : t('更新数据'))
              : found ? t('采集{platform}数据（约 {estimate}）', { platform: t(found.platform), estimate: found.estimate }) : t('采集')}
        </button>
      </div>
    </form>
  )
}

/** 采集弹窗（T08）：三态照 ConnectDialog——检查 shimmer → SetupGuide 复用 → 就绪表单。
 *  开关走 desk 快照 collectDialog（itemId），采集请求在 desk.js，弹窗可中途关掉，完成后全局 toast 回执。 */
function CollectDialogHost() {
  const openId = useDesk(s => s.collectDialog)
  if (!openId) return null
  return <CollectDialog itemId={openId} onClose={() => setDesk({ collectDialog: null })} />
}

function CollectDialog({ itemId, onClose }) {
  useLang()
  const item = useDesk(s => s.state?.items.find(i => i.id === itemId))
  const [status, setStatus] = React.useState(null)
  const [checking, setChecking] = React.useState(true)
  const check = React.useCallback(async () => {
    setChecking(true)
    const next = await monidStatus()
    setStatus(next)
    setChecking(false)
  }, [])
  React.useEffect(() => {
    let alive = true
    monidStatus().then((next) => {
      if (!alive) return
      setStatus(next)
      setChecking(false)
    })
    return () => { alive = false }
  }, [])
  if (!item) return null
  const ready = status?.state === 'ready'
  return (
    <Dialog title={ready ? (item.url ? t('更新采集数据') : t('采集发布数据')) : t('连接 Monid')} onClose={onClose} width={500}>
      {!status ? <p className="md-setup-lead md-shimmer">{t('正在检查 Monid…')}</p> : null}
      {status && !ready ? <SetupGuide status={status} checking={checking} onCheck={check} /> : null}
      {ready ? <CollectForm item={item} status={status} onClose={onClose} /> : null}
    </Dialog>
  )
}

const DONE_SUGGESTIONS = ['标题再短一点', '语气轻松一点', '开场再抓人一点', '封面大字更有冲击力']

// ===== T02 自由布局：三条分隔线握把（设计见 features/T02-自由布局/DESIGN.md §2）=====
// 用户拍板（2026-12-10）：静态只保底 min、到界不变红；但**必须有动态 max**（随窗口实测算出，
// 见 Studio/Sheet 内 chatMax/heroMax）——实测教训：对话栏没有动态 max 时能拖到把稿面挤垮
const LAYOUT_LIMITS = {
  chatWidth: { min: 240, fallback: 320 },          // 对话栏最小宽；最大 = studio宽 − 稿面保底 580（动态）
  heroHeight: { min: 102, fallback: 200 },        // hero 最小高（2026-12-16 用户拍板缩 15%：120→102）；最大 = 稿面高 − 下排保底 350（动态）
  articleRatio: { min: 30, fallback: 51 },         // 文章列最小占比 30%；分镜列最小占比挤住上限（≤70）
}
const clampLayoutValue = (kind, v) => {
  const { min, fallback } = LAYOUT_LIMITS[kind]
  const n = Number(v)
  return Number.isFinite(n) ? Math.max(min, n) : fallback
}

/** 单条分隔线握把：命中区 + 可视条。拖拽中实时 onChange（调用方即时渲染），松手 onCommit 落盘。
 *  container：坐标参照容器（chat 线用 .md-studio，hero/article 线用 .md-sheet）；
 *  toValue(ev, box, start)：把指针事件换算成业务值。start = { value, clientX, clientY }（按下瞬间快照）——
 *  一律用「起点值 + 指针位移」纯差分，禁止逐帧读 DOM 重算（布局随拖动变化会累积漂移，T02 实测教训）。
 *  min/max 仅用于钳值，不再渲染 at-limit 红态（用户拍板取消）。 */
function Resizer({ kind = 'v', container = '.md-studio', style, min, max, value, toValue, onChange, onCommit }) {
  const [active, setActive] = React.useState(false)
  const ref = React.useRef(null)
  // style.left/top 只是定位基准（骑线），自身居中由调用方 transform: translate(-50%,-50%) 完成
  // ——注意 transform 会整体平移命中区，toValue 差分用指针位移不受影响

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
      onChange(Math.min(max ?? Infinity, Math.max(min, raw)))
    }
    const up = () => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', up)
      setActive(false)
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
      className={`md-resizer ${kind === 'h' ? 'is-h' : 'is-v'} ${active ? 'is-active' : ''}`}
      style={style}
      onPointerDown={begin}
    >
      <span className="md-resizer-bar" />
    </span>
  )
}

/** 每条灵感各自选择流程；后端保存另一体裁的稿件与图片。 */
export function WorkflowSwitch({ item, format, busy = false, dirty = false }) {
  const [changing, setChanging] = React.useState(false)
  const lock = React.useRef(false)
  const select = async next => {
    if (next === format || busy || dirty || lock.current) return
    lock.current = true
    setChanging(true)
    try { await dispatchOps([{ op: 'set_creation_format', id: item.id, format: next }], { label: t('切换创作流程'), silent: true }) }
    finally { lock.current = false; setChanging(false) }
  }
  return <div className="md-workflow-switch"><div role="radiogroup" aria-label={t('创作流程')}>
    <button type="button" role="radio" aria-checked={format === 'article'} disabled={busy || changing || dirty} className={format === 'article' ? 'is-on' : ''} onClick={() => select('article')}><Icon name="pen" size={14} />{t('文章流程')}</button>
    <button type="button" role="radio" aria-checked={format === 'script'} disabled={busy || changing || dirty} className={format === 'script' ? 'is-on' : ''} onClick={() => select('script')}><Icon name="film" size={14} />{t('视频流程')}</button>
  </div>{dirty ? <span role="status">{t('请先保存修改，再切换流程。')}</span> : null}</div>
}

export function Studio() {
  const id = useDesk(s => s.focusId)
  const studioRevision = useDesk(s => s.studioRevision)
  const item = useDesk(s => s.state?.items.find(i => i.id === s.focusId))
  const origin = useDesk(s => s.sheetOrigin)
  const live = useDesk(s => s.live[s.focusId])
  const settings = useDesk(s => s.settings)
  const draftFormat = useDesk(s => s.allState?.accounts?.find(a => a.id === item?.accountId)?.draftFormat ?? s.state?.draftFormat)
  const articleBusy = useDesk(s => s.articleBusy?.[s.focusId])
  const deleting = useDesk(s => Boolean(s.deletingItems?.[s.focusId]))
  const chatOpen = useDesk(s => s.studioDock)
  const [panel, manage] = React.useState(null)
  React.useEffect(() => manage(null), [id])
  const [articleDirty, setArticleDirty] = React.useState(false)
  const [articleRemoteBusy, setArticleRemoteBusy] = React.useState(false)
  const [articleSelection, setArticleSelection] = React.useState(null)
  const articleController = React.useRef(null)
  const articleComposer = React.useRef(null)
  const ref = React.useRef(null)
  const [dragging, setDragging] = React.useState(false) // 拖拽中禁文本选择
  const [xhsPreview, setXhsPreview] = React.useState(null) // T04 发布预览弹窗（存 item，null=关）
  const layout = settings?.layout ?? {}
  // T02：拖拽中的即时本地值（settings 落盘有 500ms 防抖，拖动跟随靠它——T01 教训：防抖值不能当渲染源）
  const [liveLayout, setLiveLayout] = React.useState(null) // 拖拽中 { chatWidth?/heroHeight?/articleRatio? }，松手后清空
  const eff = { ...layout, ...(liveLayout ?? {}) }
  // 动态上限的基准：Studio 实测尺寸（T02 实测教训：只设 min 没有动态 max，对话栏能拖到把稿面挤垮）
  const [studioSize, setStudioSize] = React.useState(null)
  React.useEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return undefined
    const measure = () => { const b = el.getBoundingClientRect(); setStudioSize({ w: b.width, h: b.height }) }
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    measure()
    return () => ro.disconnect()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item?.id])
  // 对话栏动态 max：稿面保底宽 592 = article/shots 两列各 280 + bento gap 16 + sheet 右 padding 10 + 余 6
  const chatMax = studioSize ? Math.max(LAYOUT_LIMITS.chatWidth.min, studioSize.w - 592) : null
  const chatWidth = Math.min(chatMax ?? Infinity, clampLayoutValue('chatWidth', eff.chatWidth))
  const heroHeight = clampLayoutValue('heroHeight', eff.heroHeight)
  const articleRatio = clampLayoutValue('articleRatio', eff.articleRatio)
  const production = item?.production
  const format = creationFormat(item, draftFormat)
  const running = production?.status === 'running'
  const watching = running || [production?.cover, ...(production?.images ?? []), ...(format === 'article' ? [] : production?.shots ?? [])].some(isBusy)

  React.useEffect(() => {
    if (id && watching) return watchProduction(id)
    return undefined
  }, [id, watching, format])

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
  // T02 布局落盘防抖器（实例级，避免每次渲染重建定时器丢失待提交值）。
  // 松手不回弹的关键：liveLayout 保留到 saveLayout 真正落盘（settings 更新回流）后才清——
  // 防抖 500ms 期间如果清空，eff 会跳回 settings 旧值造成视觉回弹（用户实测问题1）。
  const commitTimer = React.useRef(null)
  const liveLayoutRef = React.useRef(liveLayout)
  liveLayoutRef.current = liveLayout
  const commitLayout = React.useCallback((patch) => {
    clearTimeout(commitTimer.current)
    commitTimer.current = setTimeout(() => saveLayout(patch), 500)
  }, [])
  // settings 更新回流后，清掉「已与 settings 一致」的 liveLayout 键（清掉不会回跳）
  React.useEffect(() => {
    if (!settings?.layout || !liveLayout) return
    const settled = Object.keys(liveLayout).filter(k =>
      liveLayout[k] !== undefined && settings.layout[k] !== undefined && Math.round(settings.layout[k]) === Math.round(liveLayout[k]))
    if (!settled.length) return
    setLiveLayout(s => {
      const next = { ...s }
      settled.forEach(k => { delete next[k] })
      return next
    })
  }, [settings, liveLayout])
  if (!item) return null
  const askArticle = instruction => {
    setDesk({ studioDock: true })
    if (instruction) return articleComposer.current?.send(instruction)
    articleComposer.current?.focus()
  }
  return (
    <div className={`md-studio ${chatOpen ? 'chat-open' : ''} ${dragging ? 'is-resizing' : ''}`} ref={ref} role="dialog" aria-label={t('灵感')}>
      <div className="md-studio-chat" style={{ width: chatWidth }}>
        <ChatPanel
          itemId={item.id}
          head={(
            <>
              <IconButton icon="chevL" label={t('返回灵感')} onClick={closeItem} />
              <h2>{format === 'article' ? t('文章助手') : t('成稿')}</h2>
            </>
          )}
          top={<IdeaCard article={format === 'article'} manage={manage} key={`${item.id}:${studioRevision}`} item={item} live={live} settings={settings} />}
          suggestions={format === 'article' ? [t('基于引用的素材写一版草稿')] : production?.status === 'done' ? DONE_SUGGESTIONS.map(row => t(row)) : []}
          placeholder={format === 'article' ? t('描述想写什么，或选中文字提出修改。') : running ? t('正在成稿，马上就好') : production?.status === 'done' ? t('想怎么改，直接说') : t('补充点想法，或者直接说要什么')}
          onSend={format === 'article' ? (message, options) => articleController.current?.send(message, options) || false : undefined}
          contextQuote={format === 'article' ? (articleSelection ? { label: t('选中文字'), text: articleSelection.text } : null) : undefined}
          onCancelQuote={format === 'article' ? () => { articleController.current?.clearSelection(); setArticleSelection(null) } : undefined}
          composerRef={format === 'article' ? articleComposer : undefined}
          disabled={deleting || running || Boolean(articleBusy) || articleRemoteBusy}
          intro={false}
        />
      </div>
      <button type="button" className="md-chat-toggle" aria-label={t('打开对话')} onClick={() => setDesk(s => ({ studioDock: !s.studioDock }))}><Icon name="chat" size={16} /></button>
      {/* T02 左竖线握把：对话栏宽度（右拖=变宽）。垂直居中于对话面板；坐标相对 Studio 根。
          max 动态：稿面保底 580px（两列 minmax 280 + gap），拖到头即停，挤不垮稿面 */}
      <Resizer
        kind="v"
        style={{ left: chatWidth, top: '50%', transform: 'translate(-50%, -50%)' }}
        min={LAYOUT_LIMITS.chatWidth.min}
        max={chatMax}
        value={chatWidth}
        onChange={(v) => { setDragging(true); setLiveLayout(s => ({ ...(s ?? {}), chatWidth: Math.round(v) })); commitLayout({ chatWidth: Math.round(v) }) }}
        onCommit={() => setDragging(false)}
      />
      {/* 上游 2.9.0 结构：md-studio-main 动作行（WorkflowSwitch/删除钮/版本历史）+ article 走 ArticleWorkflow、script 走 Sheet；
          Sheet 保留 fork 的 T02 布局 props 与 T04 预览回调 */}
      <div className="md-studio-main">
        <div className="md-studio-actions">
          {format === 'article' && !articleDirty && !articleBusy && !articleRemoteBusy ? <VersionHistory key={item.id} item={item} /> : null}<WorkflowSwitch item={item} format={format} busy={deleting || running || Boolean(articleBusy) || articleRemoteBusy} dirty={format === 'article' && articleDirty} /><DeleteContentButton item={item} busy={Boolean(articleBusy) || articleRemoteBusy} dirty={format === 'article' && articleDirty} /></div>
        {format === 'article'
          ? <ArticleWorkflow key={`article-${item.id}-${studioRevision}`} item={item} onDirty={setArticleDirty} onBusy={setArticleRemoteBusy} controllerRef={articleController} onSelectionChange={setArticleSelection} onAsk={askArticle} />
          : <Sheet key={`${item.id}:${studioRevision}`} item={item} live={live} layout={{ chatWidth, heroHeight, articleRatio }} liveLayout={liveLayout} setLiveLayout={setLiveLayout} onDragging={setDragging} commitLayout={commitLayout} onXhsPreview={() => setXhsPreview(item)} />}
      </div>
      {xhsPreview ? <XhsPreviewDialog item={xhsPreview} onClose={() => setXhsPreview(null)} /> : null}
      <MaterialLibrary />
      <MediaPickerDialog />
      <CollectDialogHost />
      <Materials key={`${item.id}:${studioRevision}`} item={item} settings={settings} mode={panel} close={() => manage(null)} />
    </div>
  )
}

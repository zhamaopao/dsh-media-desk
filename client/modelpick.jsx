// 助手模型选择：顶栏按钮 + 弹窗。不指定时跟随 DeepSeek Harness 默认模型。
// T11：弹窗下半区加「思考等级」——等级列表随所选模型联动（DSH 配置的 reasoning efforts），
// 只影响对话链路。草稿态：选模型/等级只改本地草稿，点「确定」一次性保存，「取消」丢弃恢复打开前状态。
import React from 'react'
import { fetchModels, saveAssistant, setDesk, useDesk } from './desk.js'
import { t } from './i18n.js'
import { Dialog, Icon } from './ui.jsx'

export function ModelButton() {
  const model = useDesk(s => s.model)
  const override = useDesk(s => s.settings?.assistant?.model)
  return (
    <button type="button" className="md-open-dock" title={t('助手模型')} onClick={() => setDesk({ modelPickOpen: true })}>
      <Icon name="spark" size={13} />{model || override || t('助手模型')}
    </button>
  )
}

export function ModelPicker() {
  const open = useDesk(s => s.modelPickOpen)
  const override = useDesk(s => s.settings?.assistant)
  const [data, setData] = React.useState(null)
  const [busy, setBusy] = React.useState(false)
  // 草稿：弹窗打开时从存档拷贝一份；选模型/等级只动草稿，确定时一次写回，取消直接丢弃
  const [draft, setDraft] = React.useState(null)
  React.useEffect(() => {
    if (!open) return
    setData(null)
    setDraft(override ? { ...override } : { provider: '', model: '', effort: '' })
    fetchModels().then(setData).catch(() => setData({ providers: [], default: null }))
  }, [open])
  if (!open) return null
  const close = () => setDesk({ modelPickOpen: false })
  const pick = (provider, model) => setDraft(s => ({ ...s, provider, model }))
  const followDefault = () => setDraft({ provider: '', model: '', effort: '' })
  const pickEffort = effort => setDraft(s => ({ ...s, effort }))
  const confirm = async () => {
    setBusy(true)
    // 一次发全量草稿（host 按键覆盖语义下全量等价整体），成功关闭
    if (await saveAssistant({ ...draft })) close()
    setBusy(false)
  }
  const isCurrent = (provider, model) => draft?.provider === provider && draft?.model === model
  // 草稿模型的档位声明（从 providers 里按草稿找当前模型行）
  const current = (data?.providers ?? []).find(p => p.provider === draft?.provider)?.models?.find(m => m.id === draft?.model)
  // 脏值警示：草稿里的等级不被草稿模型支持 → 提示确认后调用会回落，不高亮任何档
  const dirty = Boolean(draft?.effort) && !current?.efforts?.some(e => e.id === draft.effort)
  return (
    <Dialog title={t('助手模型')} onClose={close} width={480}>
      <div className="md-form">
        <div className="md-field">
          <span>{t('模型')}</span>
          <div className="md-presets">
            <button type="button" disabled={busy} className={!draft?.model ? 'is-on' : ''} onClick={followDefault}>
              {t('跟随默认')}{data?.default?.model ? `（${data.default.model}）` : ''}
            </button>
          </div>
          <small>{t('不指定时，助手跟随 DeepSeek Harness 的默认模型。')}</small>
        </div>
        {!data ? <p className="md-muted"><span className="md-shimmer">{t('正在读取可用模型…')}</span></p> : null}
        {(data?.providers ?? []).map(p => (
          <div className="md-field" key={p.provider}>
            <span>{p.name}</span>
            <div className="md-presets">
              {p.models.map(m => (
                <button type="button" key={m.id} disabled={busy} className={isCurrent(p.provider, m.id) ? 'is-on' : ''} onClick={() => pick(p.provider, m.id)}>{m.name}</button>
              ))}
            </div>
          </div>
        ))}
        {data && !data.providers.length ? <p className="md-muted">{t('还没有已接入的模型提供方。')}</p> : null}
        <div className="md-sep" />
        <div className="md-field">
          <span>{t('思考等级')}</span>
          {current?.efforts?.length ? (
            <div className="md-presets md-efforts">
              <button type="button" disabled={busy} className={!draft?.effort ? 'is-on' : ''} onClick={() => pickEffort('')}>{t('跟随宿主')}</button>
              {current.efforts.map(e => (
                <button type="button" key={e.id} disabled={busy} className={draft?.effort === e.id ? 'is-on' : ''} onClick={() => pickEffort(e.id)}>
                  {e.name}{e.id === current.defaultEffort ? <span className="md-effort-def">{t('默认')}</span> : null}
                </button>
              ))}
            </div>
          ) : (
            <small className="md-muted">{draft?.model ? t('该模型不支持思考等级') : t('选择具体模型后可设置思考等级（当前跟随默认模型）。')}</small>
          )}
          {dirty ? <small className="md-effort-warn">{t('当前保存的等级不被该模型支持，实际调用会回落')}</small> : null}
          <small>{t('等级只影响对话助手（首页与成稿页共用），成稿正文仍跟随 DeepSeek Harness 当前设置。Off 是明确关闭思考；「跟随宿主」随宿主聊天框当前档位变化。改动在点「确定」后生效。')}</small>
        </div>
        <div className="md-form-foot" style={{ marginTop: 0 }}>
          <span style={{ flex: 1 }} />
          <button type="button" className="md-btn" disabled={busy} onClick={close}>{t('取消')}</button>
          <button type="button" className="md-btn is-primary" disabled={busy} onClick={confirm}>{t('确定')}</button>
        </div>
      </div>
    </Dialog>
  )
}

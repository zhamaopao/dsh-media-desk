// Parse only a post number. Never open a user-supplied redirect as the composer.
export function replyId(value) {
  if (!value) return null
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || !/^(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/.test(url.hostname)) return null
    return /^\/(?:[\w]{1,15}|i\/web)\/status\/(\d{1,25})(?:\/|$)/.exec(url.pathname)?.[1] ?? null
  } catch { return null }
}

export function postText(item) {
  return (item.production?.article || item.drafts?.article?.text || item.body || item.title || '').trim()
}
export function composeLink(item) {
  if (item.platform !== 'X' || item.status !== 'ready' || !postText(item)) return null
  const id = replyId(item.url)
  if (item.tags?.includes('X-reply') && !id) return null
  const url = new URL('https://x.com/intent/tweet')
  if (item.tags?.includes('X-reply')) url.searchParams.set('in_reply_to', id)
  url.searchParams.set('text', postText(item))
  return url.href.length <= 2000 ? url.href : 'https://x.com/compose/post'
}

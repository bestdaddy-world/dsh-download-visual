window.__ModuleLoader__.load({
  id: 'dsh-download-visual',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'download-visual'

    const MESSAGES = {
      zh: {
        'summary.active': '正在下载 {count} 项',
        'summary.external': '外部文件写入中（{count} 项）',
        'summary.transfers': '正在处理 {count} 项下载/写入',
        'summary.paused': '{count} 项下载已暂停',
        'summary.attention': '{count} 项下载需要处理',
        'summary.count': '本会话共 {count} 项',
        'summary.expand': '展开下载详情',
        'summary.collapse': '收起下载详情',
        'summary.detailsLabel': '下载详情',
        'status.downloading': '下载中',
        'status.retrying': '重试中',
        'status.paused': '已暂停',
        'status.cancelling': '正在取消',
        'status.completed': '已完成',
        'status.failed': '失败',
        'status.cancelled': '已取消',
        'status.interrupted': '已中断',
        'status.externalWriting': '外部写入中（仅观察）',
        'status.externalFinished': '外部写入已结束',
        'status.externalInterrupted': '外部观察已中断',
        'status.reconnecting': '下载状态暂时不可用，正在重连…',
        'action.pause': '暂停',
        'action.resume': '继续',
        'action.cancel': '取消',
        'action.retry': '重试',
        'action.retryFromStart': '从头重试',
        'action.dismiss': '移除记录',
        'meta.path': '保存到',
        'meta.speed': '{speed}/s',
        'meta.eta': '剩余 {time}',
        'meta.retried': '已重试 {count} 次',
        'meta.resumable': '支持断点续传',
        'meta.notResumable': '服务器不支持断点续传',
        'meta.credentials': '鉴权信息未保存，续传请在会话中重新执行原下载命令。',
        'meta.cancelKept': '未完成的文件已保留，可稍后重试。',
        'meta.observed': '由 {tool} 启动的外部进程写入；仅观察文件增长，无法暂停、取消或续传。',
        'history.trigger': '下载记录 · {count}',
        'history.label': '查看本会话的下载记录',
        'progress.aria': '下载进度 {percent}%',
        'progress.indeterminate': '下载进度未知',
        'progress.observedUnknown': '外部写入进度未知（总大小未知）',
        'a11y.status': '下载状态：{downloading} 项下载中，{paused} 项已暂停，{failed} 项需要处理，{completed} 项已完成。',
        'a11y.observed': '其中 {count} 项为仅观察的外部文件写入。',
        'error.action.observedOnly': '该文件仅被观察，无法由本插件控制。',
        'error.action.notFound': '下载任务不存在或已被移除。',
        'error.action.busy': '当前状态无法执行该操作，请稍后再试。',
        'error.action.completed': '下载已经完成。',
        'error.action.credentials': '原下载带有鉴权信息，无法在界面中继续；请在会话中重新执行下载。',
        'error.action.spawn': '无法启动续传进程，请重试。',
        'error.action.generic': '操作失败，请稍后重试。',
        'error.code.interrupted': '下载进程已中断，可从已保存的部分继续。',
        'error.code.retrying': '网络连接中断，正在自动重试…',
        'error.code.spawnFailed': '无法启动续传进程，请重试或在会话中重新执行下载。',
        'error.code.http': '服务器返回 HTTP {status}。',
        'error.code.dns': '无法解析下载地址的主机名。',
        'error.code.refused': '下载服务器拒绝了连接。',
        'error.code.network': '连接在下载完成前被关闭。',
        'error.code.timeout': '下载连接超时。',
        'error.code.disk': '磁盘空间不足，无法继续下载。',
        'error.code.permission': '没有权限写入下载文件。',
        'error.code.missingDir': '保存目录不存在或无法写入。',
        'error.code.readonly': '目标磁盘是只读的。',
        'error.code.rename': '下载已完成，但无法替换目标文件（文件可能正被占用）。',
        'error.code.invalid': '下载地址无效或不受支持。',
        'error.code.range': '服务器返回的数据与续传校验不一致。',
        'error.code.failed': '下载失败。',
        'error.code.observationEnded': '文件观察已结束；外部进程可能仍在写入。',
        'error.code.observationLost': '跟踪的文件已不存在，可能已移动或改名。',
        'error.code.observationTimeout': '文件观察达到时间上限，尚未确认写入已经结束。',
        'size.unknown': '大小未知',
        'time.seconds': '{n} 秒',
        'time.minutes': '{m} 分 {s} 秒',
        'time.hours': '{h} 小时 {m} 分',
        'time.days': '{d} 天 {h} 小时',
      },
      en: {
        'summary.active': 'Downloading {count} items',
        'summary.external': 'Writing {count} external files',
        'summary.transfers': 'Handling {count} downloads/writes',
        'summary.paused': '{count} downloads paused',
        'summary.attention': '{count} downloads need attention',
        'summary.count': '{count} in this session',
        'summary.expand': 'Show download details',
        'summary.collapse': 'Hide download details',
        'summary.detailsLabel': 'Download details',
        'status.downloading': 'Downloading',
        'status.retrying': 'Retrying',
        'status.paused': 'Paused',
        'status.cancelling': 'Cancelling',
        'status.completed': 'Completed',
        'status.failed': 'Failed',
        'status.cancelled': 'Cancelled',
        'status.interrupted': 'Interrupted',
        'status.externalWriting': 'External write (observing)',
        'status.externalFinished': 'External write ended',
        'status.externalInterrupted': 'Observation ended',
        'status.reconnecting': 'Download status is temporarily unavailable; reconnecting…',
        'action.pause': 'Pause',
        'action.resume': 'Resume',
        'action.cancel': 'Cancel',
        'action.retry': 'Retry',
        'action.retryFromStart': 'Retry from start',
        'action.dismiss': 'Dismiss',
        'meta.path': 'Saved to',
        'meta.speed': '{speed}/s',
        'meta.eta': '{time} left',
        'meta.retried': 'Retried {count}×',
        'meta.resumable': 'Resumable',
        'meta.notResumable': 'Server does not support resume',
        'meta.credentials': 'Credentials were not stored. Run the original download command again to resume.',
        'meta.cancelKept': 'Partial data was kept for a later retry.',
        'meta.observed': 'Written by an external process launched by {tool}; only file growth is observed, so it cannot be paused, cancelled, or resumed.',
        'history.trigger': 'Downloads · {count}',
        'history.label': 'View downloads in this session',
        'progress.aria': 'Download progress {percent}%',
        'progress.indeterminate': 'Download progress unknown',
        'progress.observedUnknown': 'External write progress unknown (total size unknown)',
        'a11y.status': 'Download status: {downloading} downloading, {paused} paused, {failed} need attention, {completed} completed.',
        'a11y.observed': '{count} of these are observed external file writes.',
        'error.action.observedOnly': 'This file is observed only and cannot be controlled by this plugin.',
        'error.action.notFound': 'The download no longer exists or was removed.',
        'error.action.busy': 'That action is not available in the current state. Try again shortly.',
        'error.action.completed': 'This download has already completed.',
        'error.action.credentials': 'This download used credentials that were not stored. Run the original download command again in the session.',
        'error.action.spawn': 'Could not start the resume process. Try again.',
        'error.action.generic': 'The action failed. Try again shortly.',
        'error.code.interrupted': 'The download was interrupted. Resume from the saved partial file.',
        'error.code.retrying': 'The connection was interrupted; retrying automatically…',
        'error.code.spawnFailed': 'Could not start the resume process. Retry or rerun the download in the session.',
        'error.code.http': 'The server returned HTTP {status}.',
        'error.code.dns': 'The download host could not be resolved.',
        'error.code.refused': 'The download host refused the connection.',
        'error.code.network': 'The connection closed before the download finished.',
        'error.code.timeout': 'The download connection timed out.',
        'error.code.disk': 'There is not enough free disk space to continue.',
        'error.code.permission': 'Permission was denied while writing the download.',
        'error.code.missingDir': 'The destination directory does not exist or is not writable.',
        'error.code.readonly': 'The destination is on a read-only filesystem.',
        'error.code.rename': 'The download finished, but the destination file could not be replaced (it may be in use).',
        'error.code.invalid': 'The download URL is invalid or unsupported.',
        'error.code.range': 'The server response did not match the resume state.',
        'error.code.failed': 'The download failed.',
        'error.code.observationEnded': 'File observation ended; the external process may still be writing.',
        'error.code.observationLost': 'The observed file is no longer present; it may have been moved or renamed.',
        'error.code.observationTimeout': 'File observation reached its time limit before the write settled.',
        'size.unknown': 'size unknown',
        'time.seconds': '{n}s',
        'time.minutes': '{m}m {s}s',
        'time.hours': '{h}h {m}m',
        'time.days': '{d}d {h}h',
      },
    }

    const CSS = `
.dsh-dv-root{box-sizing:border-box;width:calc(100% - 2 * var(--dsh-composer-side-clearance,16px));max-width:var(--dsh-composer-card-max-width,720px);margin:0 auto;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:1.45;text-align:left}
.dsh-dv-card{overflow:hidden;border:1px solid var(--dsw-alias-border-l1);border-radius:14px;background:var(--dsw-alias-bg-layer-1)}
.dsh-dv-summary{display:flex;align-items:center;gap:10px;box-sizing:border-box;width:100%;margin:0;padding:9px 12px 10px;border:0;border-radius:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer;appearance:none}
.dsh-dv-summary:hover{background:color-mix(in srgb,var(--dsw-alias-label-secondary) 8%,transparent)}
.dsh-dv-summary:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}
.dsh-dv-summary-glyph{display:inline-flex;flex:none;align-items:center;justify-content:center;width:28px;height:28px;border-radius:9px;background:color-mix(in srgb,var(--dsw-alias-brand-primary) 12%,transparent);color:var(--dsw-alias-brand-primary)}
.dsh-dv-summary[data-status="retrying"] .dsh-dv-summary-glyph,.dsh-dv-summary[data-status="paused"] .dsh-dv-summary-glyph{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 14%,transparent);color:var(--dsw-alias-state-warn-primary)}
.dsh-dv-summary[data-status="completed"] .dsh-dv-summary-glyph{background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 14%,transparent);color:var(--dsw-alias-state-success-primary)}
.dsh-dv-summary[data-status="failed"] .dsh-dv-summary-glyph,.dsh-dv-summary[data-status="interrupted"] .dsh-dv-summary-glyph{background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 14%,transparent);color:var(--dsw-alias-state-error-primary)}
.dsh-dv-summary[data-status="cancelled"] .dsh-dv-summary-glyph{background:color-mix(in srgb,var(--dsw-alias-state-idle-primary) 15%,transparent);color:var(--dsw-alias-state-idle-primary)}
.dsh-dv-summary-body{display:flex;flex:1 1 auto;flex-direction:column;gap:5px;min-width:0}
.dsh-dv-summary-top,.dsh-dv-summary-foot{display:flex;align-items:baseline;gap:10px;min-width:0}
.dsh-dv-summary-title{flex:1 1 auto;min-width:0;overflow:hidden;color:var(--dsw-alias-label-primary);font-size:12px;font-weight:600;line-height:18px;text-overflow:ellipsis;white-space:nowrap}
.dsh-dv-summary-stats{flex:none;color:var(--dsw-alias-label-secondary);font-size:11px;font-variant-numeric:tabular-nums;white-space:nowrap}
.dsh-dv-summary-foot{color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px}
.dsh-dv-summary-foot>span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-dv-summary-foot>span:last-child{flex:none;text-align:right}
.dsh-dv-chevron{display:inline-flex;flex:none;align-items:center;justify-content:center;width:18px;height:18px;color:var(--dsw-alias-label-secondary);transition:transform .16s ease}
.dsh-dv-chevron.is-open{transform:rotate(180deg)}
.dsh-dv-history-button{display:inline-flex;align-items:center;gap:6px;max-width:100%;height:27px;margin:0;padding:0 10px;border:1px solid var(--dsw-alias-border-l1);border-radius:999px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;line-height:16px;white-space:nowrap;cursor:pointer;appearance:none}
.dsh-dv-history-button:hover{background:color-mix(in srgb,var(--dsw-alias-label-secondary) 8%,var(--dsw-alias-bg-layer-1));color:var(--dsw-alias-label-primary)}
.dsh-dv-history-button:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.dsh-dv-history-glyph{display:inline-flex;flex:none;color:var(--dsw-alias-brand-primary)}
.dsh-dv-history-button .dsh-dv-chevron{width:14px;height:14px}
.dsh-dv-connection{display:flex;align-items:center;gap:6px;padding:6px 12px;border-top:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-state-warn-primary);font-size:11px;line-height:16px}
.dsh-dv-connection--standalone{display:inline-flex;padding:4px 10px;border:1px solid var(--dsw-alias-border-l1);border-radius:999px;background:var(--dsw-alias-bg-layer-1)}
.dsh-dv-track{display:block;position:relative;flex:1 1 auto;min-width:36px;height:5px;overflow:hidden;border-radius:999px;background:color-mix(in srgb,var(--dsw-alias-label-secondary) 18%,transparent)}
.dsh-dv-track--summary{width:100%;height:4px}
.dsh-dv-fill{display:block;height:100%;border-radius:inherit;background:var(--dsw-alias-brand-primary);transition:width .22s linear,background-color .2s ease}
.dsh-dv-fill--retrying,.dsh-dv-fill--paused{background:var(--dsw-alias-state-warn-primary)}
.dsh-dv-fill--completed{background:var(--dsw-alias-state-success-primary)}
.dsh-dv-fill--failed,.dsh-dv-fill--interrupted{background:var(--dsw-alias-state-error-primary)}
.dsh-dv-fill--cancelled{background:var(--dsw-alias-state-idle-primary)}
.dsh-dv-fill--indeterminate{width:35%;animation:dsh-dv-slide 1.4s ease-in-out infinite}
.dsh-dv-details{display:flex;flex-direction:column;gap:6px;max-height:310px;overflow-y:auto;overscroll-behavior:contain;padding:8px;border-top:1px solid var(--dsw-alias-border-l1)}
.dsh-dv-item{display:flex;flex-direction:column;gap:6px;padding:8px 10px 9px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-2)}
.dsh-dv-item-head{display:flex;align-items:flex-start;gap:8px;min-width:0}
.dsh-dv-item-glyph{display:inline-flex;flex:none;align-items:center;justify-content:center;width:24px;height:24px;border-radius:8px;background:color-mix(in srgb,var(--dsw-alias-brand-primary) 12%,transparent);color:var(--dsw-alias-brand-primary)}
.dsh-dv-item[data-status="retrying"] .dsh-dv-item-glyph,.dsh-dv-item[data-status="paused"] .dsh-dv-item-glyph{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 14%,transparent);color:var(--dsw-alias-state-warn-primary)}
.dsh-dv-item[data-status="completed"] .dsh-dv-item-glyph{background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 14%,transparent);color:var(--dsw-alias-state-success-primary)}
.dsh-dv-item[data-status="failed"] .dsh-dv-item-glyph,.dsh-dv-item[data-status="interrupted"] .dsh-dv-item-glyph{background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 14%,transparent);color:var(--dsw-alias-state-error-primary)}
.dsh-dv-item[data-status="cancelled"] .dsh-dv-item-glyph{background:color-mix(in srgb,var(--dsw-alias-state-idle-primary) 15%,transparent);color:var(--dsw-alias-state-idle-primary)}
.dsh-dv-item-title{display:flex;flex:1 1 auto;flex-direction:column;gap:2px;min-width:0}
.dsh-dv-item-name{overflow:hidden;color:var(--dsw-alias-label-primary);font-size:12px;font-weight:600;line-height:18px;text-overflow:ellipsis;white-space:nowrap}
.dsh-dv-item-meta{color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.dsh-dv-actions{display:flex;flex:none;flex-wrap:wrap;justify-content:flex-end;gap:5px;max-width:55%}
.dsh-dv-btn{box-sizing:border-box;height:25px;margin:0;padding:0 9px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:11px;line-height:22px;white-space:nowrap;cursor:pointer;appearance:none}
.dsh-dv-btn:hover:not(:disabled){background:color-mix(in srgb,var(--dsw-alias-label-secondary) 10%,transparent)}
.dsh-dv-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.dsh-dv-btn:disabled{opacity:.48;cursor:default}
.dsh-dv-btn--primary{border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 50%,var(--dsw-alias-border-l2));color:var(--dsw-alias-brand-primary)}
.dsh-dv-btn--danger{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 35%,var(--dsw-alias-border-l2));color:var(--dsw-alias-state-error-primary)}
.dsh-dv-item-path{overflow:hidden;color:var(--dsw-alias-label-secondary);font:11px/16px var(--ds-font-family-code,ui-monospace,SFMono-Regular,Consolas,monospace);text-overflow:ellipsis;white-space:nowrap}
.dsh-dv-item-info{color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px;overflow-wrap:anywhere}
.dsh-dv-item-note{color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px;overflow-wrap:anywhere}
.dsh-dv-item-error{color:var(--dsw-alias-state-error-primary);font-size:11px;line-height:16px;overflow-wrap:anywhere}
.dsh-dv-item[data-status="retrying"] .dsh-dv-item-error{color:var(--dsw-alias-state-warn-primary)}
.dsh-dv-notice{padding:6px 10px;border-top:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-state-error-primary);font-size:11px;line-height:16px;overflow-wrap:anywhere}
.dsh-dv-sr{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}
@keyframes dsh-dv-slide{0%{transform:translateX(-110%)}100%{transform:translateX(315%)}}
@media (prefers-reduced-motion:reduce){.dsh-dv-fill{transition:none}.dsh-dv-fill--indeterminate{width:100%;opacity:.38;transform:none;animation:none}.dsh-dv-chevron{transition:none}}
@media (max-width:560px){.dsh-dv-actions{max-width:48%}.dsh-dv-item{padding:8px}.dsh-dv-summary{padding:8px 10px 9px}}
`

    function apiUrl(path) {
      const base = typeof document !== 'undefined' && document.baseURI ? document.baseURI : window.location.href
      const withSlash = base.endsWith('/') ? base : base + '/'
      return new URL('api/download-visual/' + path, withSlash).toString()
    }

    function fmtBytes(value) {
      const n = typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
      if (n < 1024) return Math.round(n) + ' B'
      const units = ['KB', 'MB', 'GB', 'TB']
      let amount = n
      let index = -1
      do {
        amount /= 1024
        index += 1
      } while (amount >= 1024 && index < units.length - 1)
      const digits = amount >= 100 ? 0 : amount >= 10 ? 1 : 2
      return amount.toFixed(digits) + ' ' + units[index]
    }

    function fmtDuration(seconds, t) {
      if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return ''
      const total = Math.max(0, Math.round(seconds))
      if (total < 60) return t('time.seconds', { n: total })
      const minutes = Math.floor(total / 60)
      if (minutes < 60) return t('time.minutes', { m: minutes, s: total % 60 })
      const hours = Math.floor(minutes / 60)
      if (hours < 24) return t('time.hours', { h: hours, m: minutes % 60 })
      return t('time.days', { d: Math.floor(hours / 24), h: hours % 24 })
    }

    function statusLabel(t, status) {
      const key = 'status.' + String(status || '')
      return t(key)
    }

    function jobStatusLabel(t, job) {
      if (!job || job.observed !== true) return statusLabel(t, job && job.status)
      if (job.status === 'downloading') return t('status.externalWriting')
      if (job.status === 'completed') return t('status.externalFinished')
      if (job.status === 'interrupted') return t('status.externalInterrupted')
      return statusLabel(t, job.status)
    }

    const ACTION_ERROR_KEYS = {
      NOT_FOUND: 'error.action.notFound',
      NOT_LIVE: 'error.action.busy',
      NOT_PAUSABLE: 'error.action.busy',
      STILL_ACTIVE: 'error.action.busy',
      NOT_RESUMABLE: 'error.action.busy',
      NOT_DISMISSIBLE: 'error.action.busy',
      ALREADY_COMPLETED: 'error.action.completed',
      RESUME_NEEDS_CREDENTIALS: 'error.action.credentials',
      SPAWN_FAILED: 'error.action.spawn',
      OBSERVED_ONLY: 'error.action.observedOnly',
    }

    function actionErrorText(t, code) {
      return t(ACTION_ERROR_KEYS[String(code || '')] || 'error.action.generic')
    }

    const JOB_ERROR_KEYS = {
      ENOTFOUND: 'error.code.dns',
      EAI_AGAIN: 'error.code.dns',
      ECONNREFUSED: 'error.code.refused',
      ECONNRESET: 'error.code.network',
      EPIPE: 'error.code.network',
      UND_ERR_SOCKET: 'error.code.network',
      ETIMEDOUT: 'error.code.timeout',
      UND_ERR_CONNECT_TIMEOUT: 'error.code.timeout',
      UND_ERR_HEADERS_TIMEOUT: 'error.code.timeout',
      UND_ERR_BODY_TIMEOUT: 'error.code.timeout',
      ENOSPC: 'error.code.disk',
      EACCES: 'error.code.permission',
      EPERM: 'error.code.permission',
      ENOENT: 'error.code.missingDir',
      ENOTDIR: 'error.code.missingDir',
      EROFS: 'error.code.readonly',
      RENAME_FAILED: 'error.code.rename',
      INVALID_URL: 'error.code.invalid',
      UNSUPPORTED_REDIRECT: 'error.code.invalid',
      INVALID_REDIRECT: 'error.code.invalid',
      UNSUPPORTED_ENCODING: 'error.code.range',
      BAD_RANGE: 'error.code.range',
      PARTIAL_FILE_CHANGED: 'error.code.range',
      OVERSIZED: 'error.code.range',
      RANGE_REJECTED: 'error.code.range',
    }

    function jobErrorText(t, job) {
      if (!job || (!job.error && !job.errorCode)) return ''
      const code = String(job.errorCode || '')
      if (code === 'RETRYING') return t('error.code.retrying')
      if (code === 'INTERRUPTED') return t('error.code.interrupted')
      if (code === 'SPAWN_FAILED') return t('error.code.spawnFailed')
      if (code === 'OBSERVATION_ENDED') return t('error.code.observationEnded')
      if (code === 'OBSERVATION_LOST') return t('error.code.observationLost')
      if (code === 'OBSERVATION_TIMEOUT') return t('error.code.observationTimeout')
      if (/^HTTP_\d+$/.test(code)) return t('error.code.http', { status: code.slice(5) })
      return t(JOB_ERROR_KEYS[code] || 'error.code.failed')
    }

    function sizeText(job, t) {
      if (typeof job.total === 'number' && job.total >= 0) return fmtBytes(job.bytes) + ' / ' + fmtBytes(job.total)
      return fmtBytes(job.bytes) + ' / ' + t('size.unknown')
    }

    function aggregateProgress(list) {
      if (list.length === 0) return { percent: null, indeterminate: false }
      if (list.length === 1) {
        const job = list[0]
        if (job.status === 'completed') return { percent: 100, indeterminate: false }
        if (typeof job.percent === 'number' && Number.isFinite(job.percent)) {
          return { percent: Math.max(0, Math.min(100, job.percent)), indeterminate: false }
        }
        return { percent: null, indeterminate: true }
      }
      if (list.every(job => typeof job.total === 'number' && job.total >= 0)) {
        let done = 0
        let total = 0
        let allCompleted = true
        for (const job of list) {
          total += job.total
          done += Math.min(job.bytes || 0, job.total)
          if (job.status !== 'completed') allCompleted = false
        }
        if (total > 0) return { percent: Math.max(0, Math.min(100, (done / total) * 100)), indeterminate: false }
        return { percent: allCompleted ? 100 : 0, indeterminate: false }
      }
      return { percent: null, indeterminate: true }
    }

    function aggregateSize(list, t) {
      if (list.length === 1) return sizeText(list[0], t)
      if (list.every(job => typeof job.total === 'number' && job.total >= 0)) {
        let done = 0
        let total = 0
        for (const job of list) {
          total += job.total
          done += Math.min(job.bytes || 0, job.total)
        }
        return fmtBytes(done) + ' / ' + fmtBytes(total)
      }
      return fmtBytes(list.reduce((sum, job) => sum + (job.bytes || 0), 0)) + ' / ' + t('size.unknown')
    }

    function useLocaleRevision(locale) {
      const [, force] = React.useReducer(value => value + 1, 0)
      React.useEffect(() => {
        if (!locale || typeof locale.subscribe !== 'function') return undefined
        const unsubscribe = locale.subscribe(() => force())
        return typeof unsubscribe === 'function' ? unsubscribe : undefined
      }, [locale])
    }

    function useDownloads(sessionId) {
      const [snap, setSnap] = React.useState({ jobs: [], loaded: false, failed: false })
      React.useEffect(() => {
        if (!sessionId) return undefined
        let alive = true
        let timer = null
        let inFlight = false
        let controller = null
        let failureCount = 0
        const markFailed = () => {
          failureCount += 1
          if (failureCount >= 3) setSnap(previous => ({ ...previous, failed: true }))
        }
        const tick = async () => {
          if (!alive) return
          if (!document.hidden && !inFlight) {
            inFlight = true
            controller = new AbortController()
            try {
              const url = apiUrl('state') + '?sessionId=' + encodeURIComponent(sessionId)
              const response = await fetch(url, {
                method: 'GET',
                credentials: 'same-origin',
                headers: { accept: 'application/json' },
                cache: 'no-store',
                signal: controller.signal,
              })
              const data = await response.json().catch(() => null)
              if (alive && response.ok && data && data.ok === true && Array.isArray(data.jobs)) {
                failureCount = 0
                setSnap({ jobs: data.jobs, loaded: true, failed: false })
              } else if (alive) {
                markFailed()
              }
            } catch (error) {
              if (alive && (!error || error.name !== 'AbortError')) {
                markFailed()
              }
            } finally {
              inFlight = false
            }
          }
          if (alive) timer = setTimeout(tick, 650)
        }
        tick()
        const onVisibility = () => {
          if (!document.hidden && alive) {
            if (timer) clearTimeout(timer)
            tick()
          }
        }
        document.addEventListener('visibilitychange', onVisibility)
        return () => {
          alive = false
          if (timer) clearTimeout(timer)
          if (controller) controller.abort()
          document.removeEventListener('visibilitychange', onVisibility)
        }
      }, [sessionId])
      return [snap, setSnap]
    }

    function StatusGlyph({ status, size }) {
      const dimension = size || 16
      const props = {
        width: dimension,
        height: dimension,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        focusable: 'false',
      }
      if (status === 'completed') {
        return h('svg', props,
          h('circle', { cx: 8, cy: 8, r: 6 }),
          h('path', { d: 'M5.1 8.2l2 2 3.8-4.2' }),
        )
      }
      if (status === 'failed' || status === 'interrupted') {
        return h('svg', props,
          h('circle', { cx: 8, cy: 8, r: 6 }),
          h('path', { d: 'M8 4.8v3.8' }),
          h('circle', { cx: 8, cy: 11.1, r: 0.65, fill: 'currentColor', stroke: 'none' }),
        )
      }
      if (status === 'paused') {
        return h('svg', props,
          h('circle', { cx: 8, cy: 8, r: 6 }),
          h('path', { d: 'M6.4 5.4v5.2M9.6 5.4v5.2' }),
        )
      }
      if (status === 'cancelled') {
        return h('svg', props,
          h('circle', { cx: 8, cy: 8, r: 6 }),
          h('path', { d: 'M5.8 5.8l4.4 4.4M10.2 5.8l-4.4 4.4' }),
        )
      }
      return h('svg', props,
        h('path', { d: 'M8 2.4v7.3' }),
        h('path', { d: 'M5.1 7l2.9 2.9L10.9 7' }),
        h('path', { d: 'M3.1 11.4v1.2a1 1 0 0 0 1 1h7.8a1 1 0 0 0 1-1v-1.2' }),
      )
    }

    function Chevron({ open }) {
      return h('span', { className: 'dsh-dv-chevron' + (open ? ' is-open' : ''), 'aria-hidden': 'true' },
        h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' },
          h('path', { d: 'M4 6l4 4 4-4' }),
        ),
      )
    }

    function ProgressBar({ job, t, summary, progress }) {
      const computed = progress || aggregateProgress([job])
      const percent = computed.percent
      const indeterminate = computed.indeterminate
      const status = job.status || 'downloading'
      const valueNow = percent === null ? undefined : Math.max(0, Math.min(100, Math.round(percent)))
      const fillStyle = indeterminate || percent === null ? undefined : { width: Math.max(0, Math.min(100, percent)) + '%' }
      // A completed job has no meaningful final `job.status` when progress is
      // aggregated; its caller passes a synthetic summary status.
      const fillStatus = status === 'completed' || status === 'failed' || status === 'interrupted' || status === 'paused' || status === 'cancelled' || status === 'retrying' || status === 'cancelling'
        ? status
        : 'downloading'
      const attributes = {
        className: 'dsh-dv-track' + (summary ? ' dsh-dv-track--summary' : ''),
      }
      if (summary) {
        // The summary bar sits inside the toggle button. Keep it decorative
        // for assistive tech; the accessible progressbar is in the details
        // row and the button text already carries the percentage.
        attributes['aria-hidden'] = 'true'
      } else {
        attributes.role = 'progressbar'
        const unknownLabel = job.observed === true ? t('progress.observedUnknown') : t('progress.indeterminate')
        attributes['aria-label'] = percent === null ? unknownLabel : t('progress.aria', { percent: valueNow })
        attributes['aria-valuemin'] = 0
        attributes['aria-valuemax'] = 100
        attributes['aria-valuenow'] = valueNow
      }
      return h('span', attributes, h('span', {
        className: 'dsh-dv-fill dsh-dv-fill--' + fillStatus + (indeterminate ? ' dsh-dv-fill--indeterminate' : ''),
        style: fillStyle,
      }))
    }

    function ActionButton({ label, kind, disabled, onClick }) {
      return h('button', {
        type: 'button',
        className: 'dsh-dv-btn' + (kind ? ' dsh-dv-btn--' + kind : ''),
        disabled: disabled === true,
        onClick,
      }, label)
    }

    function JobRow({ job, t, onAction, busy }) {
      const activeOrRetryable = ['downloading', 'retrying', 'cancelling', 'paused', 'failed', 'interrupted', 'cancelled'].includes(job.status)
      const meta = [jobStatusLabel(t, job), sizeText(job, t)]
      if (job.speed > 0 && (job.status === 'downloading' || job.status === 'retrying')) {
        meta.push(t('meta.speed', { speed: fmtBytes(job.speed) }))
      }
      if (job.etaSeconds !== null && job.etaSeconds !== undefined && job.status === 'downloading') {
        meta.push(t('meta.eta', { time: fmtDuration(job.etaSeconds, t) }))
      }
      if (job.retries > 0) meta.push(t('meta.retried', { count: job.retries }))
      const buttons = []
      if (job.canPause) {
        buttons.push(h(ActionButton, { key: 'pause', label: t('action.pause'), kind: 'primary', disabled: busy, onClick: () => onAction(job, 'pause') }))
      }
      if (job.status === 'paused' && job.canResume) {
        buttons.push(h(ActionButton, { key: 'resume', label: t('action.resume'), kind: 'primary', disabled: busy, onClick: () => onAction(job, 'resume') }))
      } else if (job.canRetry) {
        const retryLabel = job.resumable === false ? t('action.retryFromStart') : t('action.retry')
        buttons.push(h(ActionButton, { key: 'retry', label: retryLabel, kind: 'primary', disabled: busy, onClick: () => onAction(job, 'retry') }))
      }
      if (job.canCancel) {
        buttons.push(h(ActionButton, { key: 'cancel', label: t('action.cancel'), kind: 'danger', disabled: busy, onClick: () => onAction(job, 'cancel') }))
      }
      if (job.canDismiss) {
        buttons.push(h(ActionButton, { key: 'dismiss', label: t('action.dismiss'), disabled: busy, onClick: () => onAction(job, 'dismiss') }))
      }
      const errorText = jobErrorText(t, job)
      const showError = errorText.length > 0
        && (job.status === 'failed' || job.status === 'interrupted' || job.status === 'retrying')
      const infoBits = []
      if (!job.observed) {
        if (job.host) infoBits.push(job.host)
        if (job.contentType) infoBits.push(job.contentType)
        if (job.resumable === true) infoBits.push(t('meta.resumable'))
      }
      return h('div', { className: 'dsh-dv-item', 'data-status': job.status, role: 'listitem', 'aria-busy': busy },
        h('div', { className: 'dsh-dv-item-head' },
          h('span', { className: 'dsh-dv-item-glyph' }, h(StatusGlyph, { status: job.status, size: 14 })),
          h('div', { className: 'dsh-dv-item-title' },
            h('div', { className: 'dsh-dv-item-name', title: job.name }, job.name),
            h('div', { className: 'dsh-dv-item-meta' }, meta.join(' · ')),
          ),
          buttons.length > 0 ? h('div', { className: 'dsh-dv-actions' }, buttons) : null,
        ),
        h(ProgressBar, { job, t }),
        h('div', { className: 'dsh-dv-item-path', title: job.path }, t('meta.path') + ' ' + job.path),
        infoBits.length > 0 ? h('div', { className: 'dsh-dv-item-info' }, infoBits.join(' · ')) : null,
        job.observed === true ? h('div', { className: 'dsh-dv-item-note' }, t('meta.observed', { tool: job.sourceTool || 'cua_run_code' })) : null,
        showError ? h('div', { className: 'dsh-dv-item-error', title: job.error || '' }, errorText) : null,
        job.resumable === false && activeOrRetryable ? h('div', { className: 'dsh-dv-item-note' }, t('meta.notResumable')) : null,
        job.resumeNeedsCredentials ? h('div', { className: 'dsh-dv-item-note' }, t('meta.credentials')) : null,
        job.status === 'cancelled' ? h('div', { className: 'dsh-dv-item-note' }, t('meta.cancelKept')) : null,
      )
    }

    function DownloadDock({ sessionId, localeCtx, t }) {
      useLocaleRevision(localeCtx)
      const [snapshot, setSnapshot] = useDownloads(sessionId)
      const [expanded, setExpanded] = React.useState(false)
      const [pending, setPending] = React.useState({})
      const [notice, setNotice] = React.useState(null)
      const jobs = snapshot.jobs
      const failedState = snapshot.failed === true

      // Announce state transitions, never byte-level progress changes.
      const statusSignature = jobs.map(job => job.id + ':' + job.status).join('|')
      const signatureRef = React.useRef(null)
      const [announcement, setAnnouncement] = React.useState('')
      React.useEffect(() => {
        if (signatureRef.current === null) {
          signatureRef.current = statusSignature
          return
        }
        if (signatureRef.current === statusSignature) return
        signatureRef.current = statusSignature
        if (jobs.length === 0) {
          setAnnouncement('')
          return
        }
        const count = status => jobs.filter(job => job.status === status).length
        const baseAnnouncement = t('a11y.status', {
          downloading: count('downloading') + count('retrying') + count('cancelling'),
          paused: count('paused'),
          failed: count('failed') + count('interrupted'),
          completed: count('completed'),
        })
        const observedCount = jobs.filter(job => job.observed === true).length
        setAnnouncement(baseAnnouncement + (observedCount > 0 ? ' ' + t('a11y.observed', { count: observedCount }) : ''))
      }, [statusSignature, jobs, t])

      if (!sessionId) return null
      if (jobs.length === 0) {
        if (!failedState) return null
        return h(React.Fragment, null,
          h('style', null, CSS),
          h('div', { className: 'dsh-dv-root' },
            h('div', { className: 'dsh-dv-connection dsh-dv-connection--standalone', role: 'status' }, t('status.reconnecting')),
          ),
        )
      }
      const now = Date.now()
      const activeish = jobs.some(job => ['downloading', 'retrying', 'cancelling', 'paused', 'failed', 'interrupted'].includes(job.status))
      const latest = jobs.reduce((max, job) => Math.max(max, job.updatedAt || 0), 0)
      const recent = now - latest < 15000
      if (!expanded && !activeish && !recent) {
        return h(React.Fragment, null,
          h('style', null, CSS),
          h('div', { className: 'dsh-dv-root' },
            h('div', { className: 'dsh-dv-sr', role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' }, announcement),
            failedState ? h('div', { className: 'dsh-dv-connection dsh-dv-connection--standalone', role: 'status' }, t('status.reconnecting')) : null,
            h('button', {
              type: 'button',
              className: 'dsh-dv-history-button',
              'aria-expanded': false,
              title: t('history.label'),
              onClick: () => setExpanded(true),
            },
              h('span', { className: 'dsh-dv-history-glyph' }, h(StatusGlyph, { status: 'downloading', size: 13 })),
              h('span', null, t('history.trigger', { count: jobs.length })),
              h(Chevron, { open: false }),
            ),
          ),
        )
      }

      const active = jobs.filter(job => job.status === 'downloading' || job.status === 'retrying' || job.status === 'cancelling')
      const paused = jobs.filter(job => job.status === 'paused')
      const failed = jobs.filter(job => job.status === 'failed' || job.status === 'interrupted')
      let focus = jobs.slice(0, 1)
      let title = jobs[0].name
      let summaryStatus = jobs[0].status
      if (active.length > 0) {
        focus = active
        if (active.length === 1) title = active[0].name
        else if (active.every(job => job.observed === true)) title = t('summary.external', { count: active.length })
        else if (active.some(job => job.observed === true)) title = t('summary.transfers', { count: active.length })
        else title = t('summary.active', { count: active.length })
        summaryStatus = active.some(job => job.status === 'retrying') ? 'retrying' : 'downloading'
      } else if (failed.length > 0) {
        focus = failed
        title = failed.length === 1 ? failed[0].name : t('summary.attention', { count: failed.length })
        summaryStatus = failed[0].status
      } else if (paused.length > 0) {
        focus = paused
        title = paused.length === 1 ? paused[0].name : t('summary.paused', { count: paused.length })
        summaryStatus = 'paused'
      } else {
        const last = jobs[0]
        summaryStatus = last.status
        title = last.name
      }
      const progress = aggregateProgress(focus)
      const totalSpeed = focus.reduce((sum, job) => sum + (job.speed || 0), 0)
      const stats = []
      if (focus.length === 1) {
        if (progress.percent !== null) stats.push(Math.floor(progress.percent) + '%')
        if (totalSpeed > 0) stats.push(t('meta.speed', { speed: fmtBytes(totalSpeed) }))
      } else {
        if (progress.percent !== null) stats.push(Math.floor(progress.percent) + '%')
        if (totalSpeed > 0) stats.push(t('meta.speed', { speed: fmtBytes(totalSpeed) }))
      }
      let footLeft = aggregateSize(focus, t)
      if (focus.length === 1 && active.length > 0 && focus[0].etaSeconds !== null && focus[0].etaSeconds !== undefined) {
        footLeft += ' · ' + t('meta.eta', { time: fmtDuration(focus[0].etaSeconds, t) })
      }
      const footRight = focus.length === 1 ? jobStatusLabel(t, focus[0]) : t('summary.count', { count: jobs.length })
      const summaryProgress = {
        percent: progress.percent,
        indeterminate: progress.indeterminate,
      }

      const hasPending = jobId => Object.keys(pending).some(key => key.startsWith(jobId + ':'))

      const onAction = async (job, action) => {
        const key = job.id + ':' + action
        setPending(previous => ({ ...previous, [key]: true }))
        setNotice(null)
        try {
          const response = await fetch(apiUrl('action'), {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ id: job.id, action, sessionId }),
          })
          const data = await response.json().catch(() => null)
          if (!response.ok || !data || data.ok !== true) {
            setNotice(actionErrorText(t, data && data.code))
            return
          }
          if (data.removed === true) {
            setSnapshot(previous => ({ ...previous, jobs: previous.jobs.filter(item => item.id !== job.id), loaded: true }))
            return
          }
          if (data.job) {
            setSnapshot(previous => {
              const exists = previous.jobs.some(item => item.id === data.job.id)
              const nextJobs = exists
                ? previous.jobs.map(item => item.id === data.job.id ? data.job : item)
                : [data.job, ...previous.jobs]
              return { ...previous, jobs: nextJobs, loaded: true }
            })
          }
        } catch (error) {
          setNotice(actionErrorText(t, ''))
        } finally {
          setPending(previous => {
            const next = { ...previous }
            delete next[key]
            return next
          })
        }
      }

      return h(React.Fragment, null,
        h('style', null, CSS),
        h('div', { className: 'dsh-dv-root' },
          h('div', { className: 'dsh-dv-sr', role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' }, announcement),
          h('div', { className: 'dsh-dv-card' },
            h('button', {
              type: 'button',
              className: 'dsh-dv-summary',
              'data-status': summaryStatus,
              'aria-expanded': expanded,
              'aria-busy': Object.keys(pending).length > 0,
              title: expanded ? t('summary.collapse') : t('summary.expand'),
              onClick: () => setExpanded(value => !value),
            },
              h('span', { className: 'dsh-dv-summary-glyph' }, h(StatusGlyph, { status: summaryStatus, size: 17 })),
              h('span', { className: 'dsh-dv-summary-body' },
                h('span', { className: 'dsh-dv-summary-top' },
                  h('span', { className: 'dsh-dv-summary-title' }, title),
                  stats.length > 0 ? h('span', { className: 'dsh-dv-summary-stats' }, stats.join(' · ')) : null,
                ),
                h(ProgressBar, {
                  job: { status: summaryStatus },
                  t,
                  summary: true,
                  progress: summaryProgress,
                }),
                h('span', { className: 'dsh-dv-summary-foot' },
                  h('span', null, footLeft),
                  h('span', null, footRight),
                ),
              ),
              h(Chevron, { open: expanded }),
            ),
            failedState ? h('div', { className: 'dsh-dv-connection', role: 'status' }, t('status.reconnecting')) : null,
            notice ? h('div', { className: 'dsh-dv-notice', role: 'alert' }, notice) : null,
            expanded ? h('div', { className: 'dsh-dv-details', role: 'list', 'aria-label': t('summary.detailsLabel') },
              jobs.map(job => h(JobRow, {
                key: job.id,
                job,
                t,
                onAction,
                busy: hasPending(job.id),
              })),
            ) : null,
          ),
        ),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const t = ctx.locale.bind(NS)
        ctx.effect(() => ctx.locale.register(NS, MESSAGES), 'download-visual: locale')
        const DownloadVisualDock = props => h(DownloadDock, {
          sessionId: props.sessionId,
          localeCtx: ctx.locale,
          t,
        })
        ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
          name: 'conversation.input.dock',
          id: 'download-visual',
          order: 55,
          label: () => t('summary.expand'),
        }, DownloadVisualDock))
      },
    }
  },
})

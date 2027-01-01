(() => {
  if (location.origin !== MOSS_ORIGIN || self !== top) return
  const port = chrome.webview
  let sequence = 0
  const pending = new Map()
  port.addEventListener('message', ({data}) => {
    const done = pending.get(data.id)
    if (done) done(data)
  })
  window.mossNativeWindow = (action, fields) => new Promise((resolve, reject) => {
    const id = ++sequence
    if (action === 'window' && fields.op === 'close') {
      port.postMessage({id, op:'close'})
      resolve({})
      return
    }
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(Error('窗口操作超时'))
    }, 8000)
    pending.set(id, data => {
      clearTimeout(timer)
      pending.delete(id)
      data.error ? reject(Error(data.error)) : resolve(data)
    })
    if (action === 'dropFiles')
      port.postMessageWithAdditionalObjects({id, op:'files'}, globalThis.mossDroppedFiles || [])
    else port.postMessage({id, op:fields.op, edge:fields.edge})
  })
  document.addEventListener('DOMContentLoaded', () => {
    const style = document.createElement('style')
    style.textContent = 'header,.brand{app-region:drag} header :is(button,input,textarea,a,select,label,[data-action]),.brand :is(button,a),#resize b{app-region:no-drag}'
    document.head.append(style)
    document.body.classList.add('frameless')
  }, {once:true})
  // Start a system sizing loop for every pointer type, including touch.
  document.addEventListener('pointerdown', e => {
    const edge = e.target.closest('#resize [data-edge]')
    if (!edge || e.button !== 0) return
    e.preventDefault()
    e.stopImmediatePropagation()
    port.postMessage({id:0, op:'gesture', edge:edge.dataset.edge})
  }, true)
})()

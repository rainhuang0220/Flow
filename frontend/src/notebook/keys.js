// The meeting stage owns Tab. Other drawers, forms and modal dialogs keep
// native navigation. Holding Shift+Tab never toggles a click-started recording.
export function notebookKeys({enabled,open,release,previous}) {
  let pending
  function end(discard) {
    const press=pending
    pending=null
    if(!press) return
    clearTimeout(press.timer)
    press.controller.abort()
    if(press.started) release(discard)
    else if(!discard && press.manual) previous()
  }
  function keydown(e) {
    if(e.key!=='Tab' || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return false
    if(pending) {e.preventDefault();return true}
    if(e.repeat || !enabled(e.target)) return false
    if(!e.shiftKey) {
      e.preventDefault()
      open(null)
      return true
    }
    // From an editor let the browser traverse backwards normally. From the
    // stage prevent focus moving into browser chrome before keyup arrives.
    const manual=e.target===document.body || e.target===document.documentElement
    if(manual) e.preventDefault()
    const press=pending={controller:new AbortController(),manual,started:false}
    press.timer=setTimeout(()=>{
      if(pending!==press || !enabled(e.target) || document.hidden) return
      press.started=open(press.controller.signal)!==false
    },350)
    return true
  }
  function keyup(e) { if(e.key==='Tab' || e.key==='Shift') end(false) }
  function cancel() { end(true) }
  return {keydown,keyup,cancel}
}

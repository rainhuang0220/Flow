import { computed, onBeforeUnmount, ref, shallowRef } from 'vue'
import { createAnnotationSession } from '../utils/annotation-session'
import { frameCanvas } from '../notebook/capture'

// Zoom is entirely local. Keep the video playing underneath the frozen canvas,
// and transform both planes identically; pointer input is inverted in AnnotationLayer.
export function useShareView() {
  const stage = ref(null)
  const still = ref(null)
  const frozenInk = shallowRef(null)
  const elapsed = ref(0)
  const scale = ref(1)
  const offset = ref([0,0])
  const planeStyle = computed(() => ({
    transform: 'translate('+offset.value[0]+'px,'+offset.value[1]+'px) scale('+scale.value+')'
  }))
  const pointers = new Map()
  let timer

  function live() {
    clearInterval(timer)
    if (still.value) still.value.width = still.value.height = 0
    frozenInk.value = null
    elapsed.value = 0
  }
  function freeze(video) {
    if (frozenInk.value) return live()
    const canvas = frameCanvas(video)
    const dest = still.value
    dest.width = canvas.width
    dest.height = canvas.height
    dest.getContext('2d').drawImage(canvas, 0, 0)
    const started = performance.now()
    frozenInk.value = createAnnotationSession(crypto.randomUUID())
    timer = setInterval(() => { elapsed.value = Math.floor((performance.now()-started)/1000) }, 1000)
  }
  function reset() {
    scale.value = 1
    offset.value = [0,0]
    pointers.clear()
  }
  function close() { live(); reset() }
  onBeforeUnmount(close)

  const clamp = (n,min,max) => Math.min(max,Math.max(min,n))
  function zoom(target, from=[0,0], to=from) {
    const next = clamp(target,1,6)
    const rect = stage.value.getBoundingClientRect()
    offset.value = offset.value.map((n,i) => {
      const bound = (next - 1) * (i ? rect.height : rect.width) / 2
      return clamp(to[i] - (from[i]-n) * next / scale.value, -bound, bound)
    })
    scale.value = next
  }
  function location(e) {
    const r = stage.value.getBoundingClientRect()
    return [e.clientX-r.left-r.width/2, e.clientY-r.top-r.height/2]
  }
  function down(e) {
    if (e.button !== 0 || pointers.size>=2 || e.target.closest('.anno-tools')) return
    stage.value.setPointerCapture(e.pointerId)
    pointers.set(e.pointerId,location(e))
  }
  function move(e) {
    if (!pointers.has(e.pointerId)) return
    const before = pointers.get(e.pointerId)
    const after = location(e)
    pointers.set(e.pointerId,after)
    const other = [...pointers.values()].find(p=>p!==after)
    if (!other) return zoom(scale.value,before,after)
    const distance = p => Math.max(1, Math.hypot(p[0]-other[0],p[1]-other[1]))
    const center = p => p.map((v,i)=>(v+other[i])/2)
    zoom(scale.value*distance(after)/distance(before), center(before), center(after))
  }
  function up(e) { pointers.delete(e.pointerId) }
  function wheel(e) { zoom(scale.value * Math.exp(-e.deltaY/600),location(e)) }
  return {stage,still,frozenInk,elapsed,scale,planeStyle,freeze,reset,close,zoom,
    gestures:{ pointerdown:down, pointermove:move, pointerup:up, pointercancel:up, lostpointercapture:up, wheel }}
}

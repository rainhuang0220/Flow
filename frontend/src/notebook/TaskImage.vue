<template>
  <section class="task-image">
    <div class="tools">
      <button v-for="[id,label] in modes" :key="id" :aria-pressed="mode===id" :disabled="!loaded"
        @click="mode = mode===id ? '' : id">{{label}}</button>
      <button :disabled="!edits.length" @click="undo">撤销处理</button>
      <span role="status">{{status}}</span>
    </div>
    <div class="paper">
      <canvas ref="canvas" aria-label="任务配图预览" :class="{drawing:mode}"
        @pointerdown="begin" @pointermove="drag" @pointerup="finish" @pointercancel="cancel"></canvas>
      <i v-if="box" :class="mode" :style="box"></i>
    </div>
  </section>
</template>

<script setup>
import { computed, onMounted, onBeforeUnmount, ref } from 'vue'
const props = defineProps({shot:{type:Object,required:true}})
const emit = defineEmits(['ready'])
const modes = [['crop','裁剪'],['mask','遮盖']]
const canvas = ref(null), mode = ref(''), loaded = ref(false), failed = ref(false)
const edits = ref([]), box = ref(null)
const status = computed(() => failed.value ? '配图读取失败' : !loaded.value ? '正在读取配图' : mode.value
  ? '在图上拖出矩形，松开生效' : edits.value.length ? '只导出处理后的图，随记保留原图' : '请确认配图中没有无关内容')
let image, drawing
onMounted(async () => {
  try {
    image = await createImageBitmap(props.shot.blob)
    if (!canvas.value) return image.close()
    render()
    loaded.value = true
    emit('ready',true)
  } catch { failed.value = true }
})
onBeforeUnmount(() => image?.close())

// Replay integer pixel operations. Only the final raster is encoded for
// handoff; no reversible overlays, source image or edit history are exported.
function render() {
  const c = canvas.value
  c.width = image.width
  c.height = image.height
  const ctx = c.getContext('2d')
  ctx.drawImage(image,0,0)
  for (const {kind,x,y,w,h} of edits.value) {
    if (kind==='mask') {
      ctx.fillStyle='#111827'
      ctx.fillRect(x,y,w,h)
    } else {
      const pixels=ctx.getImageData(x,y,w,h)
      c.width=w
      c.height=h
      ctx.putImageData(pixels,0,0)
    }
  }
}
function undo() {
  edits.value.pop()
  render()
}
function coords(e) {
  const r=canvas.value.getBoundingClientRect()
  const limit=n=>Math.min(1,Math.max(0,n))
  return [limit((e.clientX-r.left)/r.width),limit((e.clientY-r.top)/r.height)]
}
function begin(e) {
  if (!mode.value || drawing || !e.isPrimary || e.button!==0) return
  canvas.value.setPointerCapture(e.pointerId)
  drawing={id:e.pointerId,origin:coords(e)}
  emit('ready',false)
}
function drag(e) {
  if (drawing?.id!==e.pointerId) return
  const [x,y]=coords(e), [x0,y0]=drawing.origin
  const u=Math.min(x,x0),v=Math.min(y,y0),w=Math.abs(x-x0),h=Math.abs(y-y0)
  box.value={left:u*100+'%',top:v*100+'%',width:w*100+'%',height:h*100+'%'}
  return {u,v,w,h}
}
function cancel() {
  drawing=null
  box.value=null
  emit('ready',loaded.value)
}
function finish(e) {
  if (drawing?.id!==e.pointerId) return
  const {u,v,w,h}=drag(e)
  const c=canvas.value
  const x=Math.floor(u*c.width),y=Math.floor(v*c.height)
  if (w*c.width>=2 && h*c.height>=2) {
    edits.value.push({kind:mode.value,x,y,w:Math.min(c.width,Math.ceil((u+w)*c.width))-x,h:Math.min(c.height,Math.ceil((v+h)*c.height))-y})
    render()
    mode.value=''
  }
  cancel()
}
function snapshot() {
  if (!loaded.value || drawing) throw Error('请等待配图处理完成')
  return new Promise((resolve,reject)=>canvas.value.toBlob(blob=>blob ? resolve(blob) : reject(Error('配图生成失败')),'image/png'))
}
defineExpose({snapshot})
</script>

<style scoped>
.tools{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin:8px 0}
.tools span{font-size:12px;color:var(--text-2)}
.tools button[aria-pressed=true]{background:var(--signal);color:#fff}
.paper{position:relative}
canvas{display:block;width:100%;height:auto}
canvas.drawing{cursor:crosshair;touch-action:none}
i{position:absolute;pointer-events:none;box-sizing:border-box;border:2px dashed white;outline:1px solid #111827}
.mask{background:#111827}
</style>

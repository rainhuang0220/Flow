function encode(canvas) {
  return new Promise((resolve, reject) => canvas.toBlob(blob =>
    blob ? resolve(blob) : reject(Error('截图编码失败')), 'image/png'))
}

// Snapshot synchronously before the drawer can reflow the video or a new
// sharer can replace it. Both canvases use the same object-fit:contain box.
export function frame(video) {
  return encode(frameCanvas(video))
}

export function frameCanvas(video) {
  const frozen = video instanceof HTMLCanvasElement
  if (!frozen && (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight ||
      !video.srcObject?.getVideoTracks().some(t => t.readyState === 'live' && !t.muted))) {
    throw Error('共享画面尚未就绪，请稍后再试')
  }
  const out = document.createElement('canvas')
  out.width = frozen ? video.width : video.videoWidth
  out.height = frozen ? video.height : video.videoHeight
  const ctx = out.getContext('2d')
  ctx.drawImage(video, 0, 0)
  const layer = video.parentElement?.querySelector('.anno-cv')
  if (layer?.width && layer.height) {
    const scale = Math.min(layer.width / out.width, layer.height / out.height)
    const w = out.width * scale, h = out.height * scale
    ctx.drawImage(layer, (layer.width - w)/2, (layer.height - h)/2, w, h, 0, 0, out.width, out.height)
  }
  return out
}

export async function pickFrame(signal) {
  if (!navigator.mediaDevices?.getDisplayMedia) throw Error('当前设备请粘贴图片，或在共享时截图')
  const media = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false })
  const video = document.createElement('video')
  const release = () => { media.getTracks().forEach(t => t.stop()); video.srcObject = null }
  signal.addEventListener('abort', release, { once:true })
  try {
    signal.throwIfAborted()
    video.muted = true
    video.playsInline = true
    video.srcObject = media
    await video.play()
    return frame(video)
  } finally {
    signal.removeEventListener('abort', release)
    release()
  }
}

export async function pasteImage(file) {
  const image = await createImageBitmap(file)
  try {
    if (image.width * image.height > 20000000) throw Error('图片过大，请先裁剪')
    const out = document.createElement('canvas')
    out.width = image.width
    out.height = image.height
    out.getContext('2d').drawImage(image, 0, 0)
    return encode(out)
  } finally { image.close() }
}

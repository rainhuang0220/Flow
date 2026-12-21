import { blocks } from './editor'
import { markdown } from './book'

const mime={md:'text/markdown;charset=utf-8',doc:'application/msword',pdf:'application/pdf'}
const width=475, height=720
async function picture(shot) {
  const bitmap = await createImageBitmap(shot.blob)
  const scale = Math.min(width/bitmap.width, height/bitmap.height, 1)
  const dimensions = { width:bitmap.width*scale, height:bitmap.height*scale }
  bitmap.close()
  return dimensions
}

function base64(blob) {
  return new Promise((resolve,reject)=>{
    const reader = new FileReader()
    reader.onload=()=>resolve(reader.result.split(',')[1])
    reader.onerror=()=>reject(reader.error)
    reader.readAsDataURL(blob)
  })
}
function lines(body,shots) {
  return blocks(body,shots).map(b=>{
    if (b.shot) return b
    const prefix=b.task?(b.checked?'[x] ':'[ ] '):b.bullet?'• ':b.quote?'│ ':''
    return { ...b, runs:[...(prefix?[{text:prefix}]:[]), ...b.runs].map(r=>({
      text:r.text.replace(/[\u0000-\u0008\u000b-\u001f]/g,'').replaceAll('\t','    '),
      sizePt:b.heading ? [0,22,18,16,14,13,12][b.heading] : 11,
      bold:!!(r.bold||b.heading),italic:!!r.italic,strike:!!r.strike,
      ...(r.code ? {fontFamily:'Courier New'} : {})
    })) }
  })
}
async function word(content) {
  const {writeWord,picturePadding} = await import('./doc')
  const lengths=[]
  const blocks=[]
  for(const b of content) {
    if(!b.shot) { blocks.push({kind:'paragraph',runs:b.runs}); continue }
    const {width,height}=await picture(b.shot)
    lengths.push(b.shot.blob.size)
    const padded=new Blob([new Uint8Array(picturePadding),b.shot.blob])
    blocks.push({kind:'image',format:'png',base64:await base64(padded),widthPt:width,heightPt:height,altText:b.alt})
  }
  return writeWord(blocks,lengths)
}

async function pdf(content) {
  const [{PDFDocument,degrees,rgb},kit,regular,bold,{trueType}] = await Promise.all([
    import('pdf-lib'),import('@pdf-lib/fontkit'),
    import('@fontsource/noto-sans-sc/files/noto-sans-sc-chinese-simplified-400-normal.woff?url'),
    import('@fontsource/noto-sans-sc/files/noto-sans-sc-chinese-simplified-700-normal.woff?url'),import('./font')
  ])
  const out=await PDFDocument.create()
  out.registerFontkit(kit.default)
  async function font(src) {
    const res=await fetch(src.default)
    if(!res.ok) throw Error('字体加载失败')
    return out.embedFont(trueType(await res.arrayBuffer()))
  }
  const normal=await font(regular)
  const strong=content.some(b=>b.runs?.some(r=>r.bold))?await font(bold):normal
  const known=new Set(normal.getCharacterSet())
  let page, y
  function space(h) {
    if(!page || y-h<56) {
      page=out.addPage([595,842])
      y=786
      page.drawText(String(out.getPageCount()),{x:535,y:28,size:9,font:normal,color:rgb(.35,.35,.35)})
    }
  }
  // Rare characters outside the packaged font use the system fallback glyph.
  const cache=new Map()
  async function drawFallback(c,x,y,size) {
    if(!cache.has(c)){
      const canvas=document.createElement('canvas')
      canvas.width=canvas.height=96
      const g=canvas.getContext('2d')
      g.font='80px sans-serif'
      g.fillText(c,0,76,96)
      cache.set(c,await out.embedPng(canvas.toDataURL()))
    }
    page.drawImage(cache.get(c),{x,y:y-size*.2,width:size,height:size})
  }
  for (const b of content) {
    if(b.shot) {
      const dims=await picture(b.shot)
      space(dims.height)
      y-=dims.height
      page.drawImage(await out.embedPng(await b.shot.blob.arrayBuffer()),{x:60,y,...dims})
      y-=12
      continue
    }
    const size=b.runs[0]?.sizePt || 11
    const h=size*1.5
    if(b.heading) y-=6
    space(h)
    let x=60
    for(const r of b.runs){
      const f=r.bold?strong:normal
      const color=b.quote?rgb(.28,.32,.38):rgb(.08,.1,.14)
      let text='',w=0
      function flush(){
        if(!text) return
        page.drawText(text,{x,y:y-size,font:f,size,color,xSkew:degrees(r.italic?12:0)})
        if(r.strike) page.drawLine({start:{x,y:y-size*.65},end:{x:x+w,y:y-size*.65},thickness:.8,color})
        x+=w
        text=''; w=0
      }
      for(const c of r.text){
        const fallback=!known.has(c.codePointAt(0))
        const advance=fallback?size:f.widthOfTextAtSize(c,size)
        if(x+w+advance>535) {flush(); x=60; y-=h; space(h)}
        if(fallback) {flush();await drawFallback(c,x,y-size,size); x+=advance}
        else { text+=c; w+=advance }
      }
      flush()
    }
    y-=h+4
  }
  return out.save()
}

export async function exportFile(body,shots,format,room,suffix,signal) {
  const data = format==='md'?await markdown(body,shots):
    await (format==='pdf'?pdf:word)(lines(body,shots))
  const blob=new Blob([data],{type:mime[format]})
  const name='Flow-'+room+'-'+suffix+'.'+format
  if (import.meta.env.VITE_PACKAGED === '1' && navigator.userAgent.includes('FlowPack/1')) {
    const value=format==='md'?data:await base64(blob)
    if (!signal.aborted && window.prompt('FlowExport/'+name,value)===null) throw Error('无法导出文件')
    return
  }
  if(signal.aborted) return
  const link=document.createElement('a')
  link.download=name
  link.href=URL.createObjectURL(blob)
  link.click()
  setTimeout(()=>URL.revokeObjectURL(link.href),10000)
}

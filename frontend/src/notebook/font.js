import { unzlibSync } from 'fflate'

// The bundled WOFF1 assets contain TrueType tables. Reconstruct the sfnt
// locally so PDF readers do not have to support WOFF or find a system font.
// Subsetting these CJK fonts with fontkit can produce missing glyph outlines.
export function trueType(buffer) {
  const w=new DataView(buffer)
  if(w.getUint32(0)!==0x774f4646 || w.getUint32(4)!==0x10000) throw Error('字体文件格式错误')
  const n=w.getUint16(12), exponent=Math.floor(Math.log2(n))
  const bytes=new Uint8Array(w.getUint32(16))
  const out=new DataView(bytes.buffer)
  out.setUint32(0,0x10000)
  out.setUint16(4,n)
  out.setUint16(6,16*(1<<exponent))
  out.setUint16(8,exponent)
  out.setUint16(10,16*(n-(1<<exponent)))
  let pos=12+n*16, head
  for(let i=0;i<n;i++){
    const src=44+i*20,dst=12+i*16,tag=w.getUint32(src)
    const offset=w.getUint32(src+4),compressed=w.getUint32(src+8),length=w.getUint32(src+12)
    out.setUint32(dst,tag)
    out.setUint32(dst+4,w.getUint32(src+16))
    out.setUint32(dst+8,pos)
    out.setUint32(dst+12,length)
    const raw=new Uint8Array(buffer,offset,compressed)
    bytes.set(compressed===length?raw:unzlibSync(raw),pos)
    if(tag===0x68656164) head=pos
    pos+=(length+3)&~3
  }
  if(!head || pos!==bytes.length) throw Error('字体文件不完整')
  out.setUint32(head+8,0)
  let sum=0
  for(let i=0;i<pos;i+=4) sum=(sum+out.getUint32(i))>>>0
  out.setUint32(head+8,0xb1b0afba-sum)
  return bytes
}

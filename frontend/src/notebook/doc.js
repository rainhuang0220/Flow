import { writeDocContent } from 'doc-codec'
import { readCompoundFile, writeCompoundFile } from 'archive-codec'

// doc-codec 6.1.30 emits a bare blip with an empty SpContainer. Its reader
// accepts that, but Writer needs the picture frame and its embedded store.
// Reserve the missing bytes before the codec computes all stream offsets.
const barePrefix=101, fullPrefix=247
export const picturePadding=fullPrefix-barePrefix

function pictureHeader(data,uid,id) {
  const view=new DataView(data.buffer,data.byteOffset,data.length)
  const u16=(p,n)=>view.setUint16(p,n,true)
  const u32=(p,n)=>view.setUint32(p,n,true)
  const record=(p,flags,type,length)=>{
    u16(p,flags); u16(p+2,type); u32(p+4,length)
  }
  if(view.getUint16(6,true)!==100 || view.getUint16(78,true)!==0xf01e ||
     data[fullPrefix]!==137) throw Error('Word 图片数据格式不匹配')
  // MS-DOC PICF and MS-ODRAW OfficeArtInlineSpContainer, pictureFrame.
  u32(0,data.length)
  u16(4,68)
  data.fill(0,68,fullPrefix)
  record(68,15,0xf004,102)
  record(76,0x4b2,0xf00a,8)
  u32(84,1025+id); u32(88,0xa00)
  const properties=[
    [129,0],[130,0],[131,0],[132,0],[0x4104,1],[262,0],
    [319,0],[385,0xffffff],[387,0],[447,0x100010],[511,0x80000]
  ]
  record(92,properties.length*16+3,0xf00b,properties.length*6)
  properties.forEach(([key,value],i)=>{ u16(100+6*i,key); u32(102+6*i,value) })
  record(166,0,0xf010,4)
  u32(174,0x80000000)
  // Embedded BStore entry (PNG), followed by its OfficeArtBlipPNG.
  record(178,0x62,0xf007,data.length-186)
  data[186]=data[187]=6
  data.set(uid,188)
  u32(206,data.length-222); u32(210,1)
  record(222,0x6e00,0xf01e,data.length-230)
  data.set(uid,230)
  data[246]=255
}
export async function writeWord(blocks,lengths) {
  const file=writeDocContent({kind:'wordprocessing',metadata:{},sections:[{
    pageSize:{widthPt:595,heightPt:842},margins:{topPt:56,bottomPt:56,leftPt:56,rightPt:56},blocks
  }]})
  if(!lengths.length) return file
  const streams=readCompoundFile(file)
  const data=streams.find(s=>s.path==='Data').bytes
  let start=0
  for(const [id,length] of lengths.entries()) {
    const end=start+fullPrefix+length
    const chunk=data.subarray(start,end)
    const hash=await crypto.subtle.digest('SHA-256',chunk.subarray(fullPrefix))
    pictureHeader(chunk,new Uint8Array(hash,0,16),id)
    start=end
  }
  if(start!==data.length) throw Error('Word 图片长度不匹配')
  return writeCompoundFile(streams)
}

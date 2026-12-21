// Return one replacement and the selection inside it. The caller performs
// a single browser edit so Undo treats formatting as a single operation.
export function editRange(text, a, b, action) {
  const marks = { bold:'**', italic:'*', strike:'~~', code:'\x60' }
  const m = marks[action]
  const selected = text.slice(a,b)
  if (m) {
    const n = m.length
    if (a >= n && text.slice(a-n,a) === m && text.slice(b,b+n) === m)
      return [a-n,b+n,selected,0,selected.length]
    if (selected.length >= 2*n && selected.startsWith(m) && selected.endsWith(m))
      return [a,b,selected.slice(n,-n),0,selected.length-2*n]
    return [a,b,m + selected + m,n,n+selected.length]
  }
  if (action === 'link') {
    const prefix = '[' + (selected || '链接') + ']('
    return [a,b,prefix + 'https://)',prefix.length,prefix.length+8]
  }
  const start = a ? text.lastIndexOf('\n',a-1)+1 : 0
  const end = b>a && text[b-1]==='\n' ? b-1 : text.indexOf('\n',b)
  const to = end < 0 ? text.length : end
  const lines = text.slice(start,to).split('\n')
  const prefix = action === 'quote' ? '> ' : action === 'bullet' ? '- ' :
    action === 'task' ? '- [ ] ' : action ? '#'.repeat(Number(action))+' ' : ''
  const remove = lines.every(line=>line.startsWith(prefix))
  const changed = lines.map(line => {
    if (remove && prefix) return line.slice(prefix.length)
    return prefix + line.replace(/^(?:#{1,6} |> |- (?:\[[ xX]\] )?)/,'')
  })
  const result = changed.join('\n')
  const pos = Math.max(0,a-start+changed[0].length-lines[0].length)
  return [start,to,result,a===b?pos:0,a===b?pos:result.length]
}

export function inline(text) {
  const pieces = []
  let start=0
  const pattern = /\*\*([^*\n]+)\*\*|~~([^~\n]+)~~|\x60([^\x60\n]+)\x60|\*([^*\n]+)\*/g
  for (const match of text.matchAll(pattern)) {
    if (match.index>start) pieces.push({text:text.slice(start,match.index)})
    const [,bold,strike,code,italic] = match
    pieces.push({ text:bold || strike || code || italic, bold:!!bold, strike:!!strike, italic:!!italic, code:!!code })
    start = match.index+match[0].length
  }
  if (start<text.length || !pieces.length) pieces.push({text:text.slice(start)})
  return pieces
}

// A plain-text subset. Never inject HTML, load remote images or navigate
// to URLs supplied by an imported file.
export function blocks(body,shots) {
  const lookup = new Map(shots.map(s=>[s.id,s]))
  let fenced=false
  return body.split('\n').map((line,index)=>{
    const block = {index,line}
    if (/^\x60{3}/.test(line)) { fenced=!fenced; return {...block,runs:[]} }
    if (fenced) return {...block,runs:[{text:line,code:true}]}
    const image = /^!\[([^\]]*)\]\(shots\/([a-f\d-]+)\.png\)\s*$/i.exec(line)
    if (image && lookup.has(image[2])) return {...block,shot:lookup.get(image[2]),alt:image[1]}
    const match = /^(#{1,6} |> |- \[[ xX]\] |- )/.exec(line)
    const tag = match?.[0] || ''
    return {...block, heading:tag.startsWith('#') ? tag.length-1 : 0,
      quote:tag==='> ', bullet:tag==='- ', task:tag.startsWith('- ['), checked:/x/i.test(tag),
      runs:inline(line.slice(tag.length)) }
  })
}

export async function readMarkdown(file) {
  if (!/\.(?:md|markdown)$/i.test(file.name)) throw Error('请选择 .md 或 .markdown 文件')
  if (file.size > 32*1024*1024) throw Error('文件超过 32 MiB，请拆分后打开')
  let text
  try { text = new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer()).replace(/\r\n?/g,'\n') }
  catch { throw Error('请使用 UTF-8 编码保存 Markdown 文件') }
  if (text.includes('\0')) throw Error('无法读取该文本文件')
  const shots = [], known = new Map()
  // Rehydrate Flow exports while keeping unknown Markdown untouched.
  const body = text.replace(/!\[([^\]\n]*)\]\(data:image\/png;base64,([A-Za-z0-9+/=]+)\)/g,(all,alt,data)=>{
    if (!known.has(data)) {
      const bytes = Uint8Array.from(atob(data),c=>c.charCodeAt(0))
      if (bytes.length<24 || !data.startsWith('iVBORw0KGgo')) throw Error('文档内 PNG 数据损坏')
      const view = new DataView(bytes.buffer)
      if (view.getUint32(16)*view.getUint32(20)>20000000) throw Error('文档内图片过大')
      const id=crypto.randomUUID().slice(0,8)
      known.set(data,id)
      shots.push({id,at:Date.now(),label:'导入',blob:new Blob([bytes],{type:'image/png'}),alt})
    }
    return '!['+alt+'](shots/'+known.get(data)+'.png)'
  })
  return {body,shots}
}

import test from 'node:test'
import assert from 'node:assert/strict'
import { blank, stamp, reference, nearestRows, handoff, markdown } from '../src/notebook/book.js'
import { extractMinutes } from '../src/captions/text.js'

test('private notebooks use both account and room', () => {
  const first=blank(1,234,'A')
  assert.equal(first.key,blank('1','234','B').key)
  assert.notEqual(first.key,blank(12,34,'A').key)
  assert.notEqual(first.key,blank(2,234,'A').key)
  assert.throws(()=>blank(null,234,'A'))
})
test('candidate quotes cover only same-room speech intervals, ordered by spoken time', () => {
  const doc={room:'12',started:5000,rows:[
    {kind:'segment',id:3,startMs:130000,endMs:135000},
    {kind:'segment',id:2,startMs:1000,endMs:10000},
    {kind:'gap',id:1,startMs:1000,endMs:2000},
    {kind:'segment',id:4,startMs:130001,endMs:140000}
  ]}
  assert.deepEqual(nearestRows([doc,{...doc,room:'21'}],12,75000).map(x=>x.id),[2,3])
})
test('handoff preserves corrections, explicit unknowns and the selected image only',async()=>{
  const shot={label:'共享',at:0,id:'abcdef'}
  const text=handoff({shot,what:'只改图二',who:'',due:'',check:'不换算',quote:{speaker:'林',text:'八百',correction:'八千',at:2000}})
  for(const part of [reference(shot),stamp(2000),'待定','不换算','八百','八千']) assert(text.includes(part))
  assert.equal(await markdown(text,[{id:'other'}]),text)
})
test('cancellation and question cannot be promoted to affirmative actions',()=>{
  const rows=['先别提交。','我不同意。','是否需要延期？','最终决定，明天交付。'].map((text,id)=>({kind:'segment',id,text}))
  const result=extractMinutes(rows)
  assert.deepEqual(result.index.actions,[3])
  assert.deepEqual(result.index.decisions,[3])
  assert.deepEqual(result.index.cautions,[0,1])
  assert.deepEqual(result.index.questions,[2])
})
test('late decisions survive the 12 item budget and selection respects corrections',()=>{
  const rows=Array.from({length:15},(_,id)=>({kind:'segment',text:'这个问题待定。',id}))
  rows.push({id:15,kind:'segment',text:'听得到吗？',reading:'周五交一版。'})
  const {highlights}=extractMinutes(rows)
  assert.equal(highlights.length,12)
  assert.equal(highlights.at(-1),15)
  assert.deepEqual(highlights,[...highlights].sort((a,b)=>a-b))
})

import { blocks, editRange, readMarkdown } from '../src/notebook/editor.js'
import { reviewFlags } from '../src/notebook/book.js'

test('wrapping, reselecting and toggling back preserves Chinese text',()=>{
  assert.deepEqual(editRange('选这一段',1,4,'bold'),[1,4,'**这一段**',2,5])
  assert.deepEqual(editRange('选**这一段**',3,6,'bold'),[1,8,'这一段',0,3])
  assert.equal(editRange('',0,0,'link')[2],'[链接](https://)')
  assert.deepEqual(editRange('a\nb\nc',0,4,3),[0,3,'### a\n### b',0,11])
  assert.equal(editRange('### a',5,5,0)[2],'a')
  assert.equal(editRange('\nb',0,0,1)[2],'# ')
})
test('preview preserves local Markdown safely and never resolves external images',async()=>{
  const body='<script>doNothing()</script>\n![x](https://example.org/)\n- [x] **改完**\n# 评审'
  const file=await readMarkdown(new File(['\ufeff'+body.replaceAll('\n','\r\n')],'评审.MD'))
  assert.equal(file.body,body)
  const [html,image,task,title]=blocks(file.body,[])
  assert.equal(html.runs[0].text,'<script>doNothing()</script>')
  assert.equal(image.shot,undefined)
  assert(task.checked && task.runs[0].bold)
  assert.equal(title.heading,1)
  await assert.rejects(()=>readMarkdown(new File(['x'],'bad.html')))
  await assert.rejects(()=>readMarkdown(new File([new Uint8Array([255])],'bad.md')))
})
test('review flags flag later revisions, preserve conditions and omit unselected rows',()=>{
  const quote={at:1000,speaker:'林',text:'修改图2',correction:'修改图3'}
  const revision={at:2000,speaker:'许',text:'改为周四，只改单位'}
  const draft={quote,what:'更新图三',who:'',due:'',check:''}
  assert.equal(reviewFlags(draft,[revision]).length,2)
  assert(!handoff(draft).includes(revision.text))
  draft.revision=revision
  assert(reviewFlags(draft,[revision]).some(t=>t.includes('限制条件')))
  assert(handoff(draft).includes(revision.text))
  draft.what='只改单位'
  assert.deepEqual(reviewFlags(draft,[revision]),['校对修改了数字'])
})

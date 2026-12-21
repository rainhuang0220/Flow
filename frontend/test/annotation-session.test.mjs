import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createAnnotationSession} from '../src/utils/annotation-session.js'

const colors=['#2563eb','#16a34a','#d97706']
function incoming(session,share,rev,owner,id) {
  const send = (type,data={}) => session.receive({type,share,rev,id,...data},owner)
  send('anno-start',{color:colors[0]})
  send('anno-points',{points:[[0,0],[1,1]]})
  send('anno-end')
}

test('three authors can only undo their own strokes, including after a local freeze',()=>{
  const s=createAnnotationSession('test')
  for(const owner of ['one','two','three'])incoming(s,'test',0,owner,owner+'-1')
  s.receive({type:'anno-undo',share:'test',rev:0,id:'two-1'},'one')
  assert.equal(s.strokes.length,3)
  assert.equal(s.undo('two'),'two-1')
  s.pin()
  incoming(s,'test',0,'three','three-2')
  assert.equal(s.undo('three'),'three-2')
  assert.equal(s.undo('three'),undefined)
  assert.equal(s.pinned.size,2)
  s.restore()
  assert.equal(s.undo('three'),'three-1')
  assert.deepEqual(s.strokes.map(s=>s.id),['one-1'])
})

test('join during a stroke, reject foreign and old packets, and clear every view together',()=>{
  const share = 'current'
  const s=createAnnotationSession(share,{rev:2,strokes:[{owner:'a',id:'a-1',color:colors[0],points:[[0,0]],done:false}]})
  let resets=0
  const detach=s.attach({drawStroke(){},reset(){resets++}})
  s.attach({drawStroke(){},reset(){resets++}})
  const send = (type,from) => s.receive({type,share,rev:2,id:'a-1',points:[[1,1]]},from)
  send('anno-points','other')
  send('anno-points','a')
  send('anno-end','a')
  assert.deepEqual(s.strokes[0].points,[[0,0],[1,1]])
  s.pin()
  send('anno-clear','host')
  assert.equal(resets,2)
  assert.equal(s.pinned.size,0)
  detach()
  incoming(s,'previous',3,'a','a-1')
  incoming(s,share,2,'a','a-1')
  assert.equal(s.strokes.length,0)
  incoming(s,share,3,'a','a-2')
  assert.equal(s.strokes.length,1)
  s.clear()
  assert.equal(resets,3)
})

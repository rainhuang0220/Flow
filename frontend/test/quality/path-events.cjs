// Local fixtures issue tickets named local1, local2, ... . Keep internal
// peer IDs only in memory. Never copy log text, addresses or close reasons.
function serverEvents(start){
  const seats=new Map(), events=new Map()
  function line(text){
    const membership=text.match(/Room \d+: participant local(\d+) \((peer-[0-9a-f]{8})\) (joined|left), total: \d+$/)
    const path=text.match(/Peer (peer-[0-9a-f]{8}) connection=(\w+) ice=(\w+) dtls=(\w+) pair=/)
    const socket=text.match(/Peer (peer-[0-9a-f]{8}) WebSocket error:/)
    if(!membership&&!path&&!socket)return
    const peer=membership?.[2]??path?.[1]??socket[1]
    if(membership?.[3]==='joined')seats.set(peer,Number(membership[1]))
    const seat=seats.get(peer)
    if(!seat)return
    const queue=events.get(seat)??[]
    const state=value=>['new','checking','connecting','connected','completed','closed','disconnected','failed'].includes(value)?value:'unknown'
    const detail=path?['path',...path.slice(2).map(state)]:[socket?'ws-error':membership[3]]
    queue.push([Date.now()-start,...detail])
    if(queue.length>16)queue.shift()
    events.set(seat,queue)
    if(membership?.[3]==='left')seats.delete(peer)
  }
  return {line,forSeat:seat=>events.get(seat)?.slice()??[]}
}

// Invoked in the test browser. The shared epoch aligns browser and SFU
// observations, while the second clock is relative to the current document.
function observePath(start){
  const events=window.testPath=[]
  const note=(type,...values)=>{
    events.push([Date.now()-start,Math.round(performance.now()),type,...values])
    if(events.length>24)events.shift()
  }
  note('document',Number(!!document.wasDiscarded))
  for(const name of ['freeze','resume','visibilitychange']){
    document.addEventListener(name,()=>note(name,Number(document.hidden)))
  }
  for(const name of ['pagehide','pageshow','offline','online']){
    window.addEventListener(name,()=>note(name))
  }
  window.WebSocket=class extends WebSocket{
    constructor(url,...rest){
      super(url,...rest)
      if(!String(url).includes('/sfu/'))return
      this.addEventListener('open',()=>note('ws-open'))
      this.addEventListener('error',()=>note('ws-error'))
      this.addEventListener('close',e=>note('ws-close',e.code,Number(e.wasClean)))
    }
  }
  window.RTCPeerConnection=class extends RTCPeerConnection{
    constructor(...args){
      super(...args)
      const status=type=>note(type,this.iceConnectionState,this.connectionState,
        this.signalingState,window.__sfu?.ws?.readyState??null)
      this.addEventListener('iceconnectionstatechange',()=>status('ice'))
      this.addEventListener('connectionstatechange',()=>status('peer'))
    }
  }
}

module.exports={serverEvents,observePath}

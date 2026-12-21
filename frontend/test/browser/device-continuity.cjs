// Evaluated in each browser document after pairing. Keep the first event
// even if a reconnect restores the counter values before the next minute.
function watchDevicePeers(page=globalThis){
  const initial=page.pcs.slice()
  const active=initial.filter(pc=>pc.connectionState!=='closed')
  let problem=active.length?null:'no active peer'
  for(const pc of active){
    const check=()=>{
      for(const key of ['iceConnectionState','connectionState']){
        if(['disconnected','failed','closed'].includes(pc[key]))problem??=key+' '+pc[key]
      }
    }
    pc.addEventListener('iceconnectionstatechange',check)
    pc.addEventListener('connectionstatechange',check)
    check()
  }
  page.devicePeerProblem=()=>{
    if(problem)return problem
    if(initial.length!==page.pcs.length||initial.some((pc,i)=>pc!==page.pcs[i]))return 'peer replaced'
    for(const pc of active){
      if(pc.connectionState!=='connected')return 'connectionState '+pc.connectionState
      if(!['connected','completed'].includes(pc.iceConnectionState))return 'iceConnectionState '+pc.iceConnectionState
    }
    return null
  }
}

module.exports={watchDevicePeers}

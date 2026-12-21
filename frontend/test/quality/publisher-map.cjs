// A seat survives reconnects, but the SFU issues a new peer ID on every join.
// Resolve only the publishers once per tick, then share that snapshot across
// all receivers. Keep peer IDs out of the saved samples.
async function syncSources(sessions,hosted){
  const publishers=sessions.slice(0,hosted?1:2)
  const peers=await Promise.all(publishers.map(async s=>{
    try {
      return await s.page.evaluate(()=>window.__sfu?.localPeerId)
    } catch(cause) {
      // Resolve the failing page before lab() closes the entire browser.
      // The last receiver sampled may be a different seat.
      throw Object.assign(new Error('publisher lookup failed',{cause}),{
        publisherSeat:s.id,pageClosed:s.page.isClosed?.()
      })
    }
  }))
  const sources=publishers.map((s,i)=>{
    const id=peers[i]
    const peer=id && peers.indexOf(id)===peers.lastIndexOf(id)?id:null
    if(!peer || (s.publisherPeer && s.publisherPeer!==peer))s.publisherChanged=true
    s.publisherPeer=peer
    return {id:s.id,peer}
  })
  for(const s of sessions)s.sources=sources.filter(p=>p.id!==s.id)
  return sources.every(p=>p.peer)
}

module.exports={syncSources}

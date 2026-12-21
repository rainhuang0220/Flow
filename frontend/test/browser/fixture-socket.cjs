module.exports = async function fixtureSocket(page, width=32, height=32) {
  await page.evaluateOnNewDocument((width,height) => {
    localStorage.setItem('token', 'fixture')
    localStorage.setItem('userId', '1')
    localStorage.setItem('username', 'rain')
    localStorage.setItem('displayName', 'rain')
    localStorage.setItem('role', 'USER')
    const Original = WebSocket
    function FlowSocket(url, protocols) {
      if (!String(url).includes('/sfu/')) return new Original(url, protocols)
      window.__flowTestSocket = this
      this.readyState = 0
      const pc = new RTCPeerConnection()
      let chain = Promise.resolve()
      pc.onicecandidate = ({candidate}) => {
        if (candidate && this.readyState === 1) {
          this.onmessage?.({data:JSON.stringify({type:'ice-candidate',data:{candidate}})})
        }
      }
      this.send = (raw) => {
        let msg
        try { msg = JSON.parse(raw) } catch { return }
        if (msg.type === 'ice-candidate') {
          chain = chain.then(() => pc.addIceCandidate(msg.data.candidate)).catch(console.error)
          return
        }
        if (msg.type !== 'offer' || !msg.data || !msg.data.sdp) return
        chain = chain.then(async () => {
          if (window.__holdAnswer) await new Promise(resolve => { this.releaseAnswer = resolve })
          await pc.setRemoteDescription(msg.data.sdp)
          const answer = await pc.createAnswer()
          await pc.setLocalDescription(answer)
          if (this.onmessage) {
            this.onmessage({ data: JSON.stringify({ type: 'answer', data: { sdp: pc.localDescription } }) })
          }
        }).catch(err => console.error('fake-sfu', err && err.message))
      }
      this.close = () => { this.readyState = 3; pc.close() }
      this.addEventListener = () => {}
      this.removeEventListener = () => {}
      setTimeout(() => {
        this.readyState = 1
        if (this.onopen) this.onopen({})
        if (this.onmessage) {
          this.onmessage({ data: JSON.stringify({ type: 'joined', data: { peer_id: 'self', participants: [], chat: 1, ink: window.__flowInk ? 1 : 0 } }) })
        }
      }, 30)
    }
    FlowSocket.CONNECTING = 0
    FlowSocket.OPEN = 1
    FlowSocket.CLOSING = 2
    FlowSocket.CLOSED = 3
    window.WebSocket = FlowSocket
    if (navigator.mediaDevices) {
      navigator.mediaDevices.getDisplayMedia = async () => {
        const canvas = document.createElement('canvas')
        canvas.width = width
        canvas.height = height
        const g = canvas.getContext('2d')
        g.fillStyle = '#246'
        g.fillRect(0, 0, width, height)
        if (width > 320) {
          g.fillStyle = '#fff'
          g.font = 'bold 60px sans-serif'
          g.fillText('Week 04   /   Mobile',90,150)
          g.font = '40px sans-serif'
          for (let i=0;i<10;i++) {
            g.fillText('Test '+(i+1),100,305+i*68)
            g.fillStyle = i===3?'#4f9dff':'#acc4db'
            g.fillRect(290,268+i*68,1200-i*84,40)
            g.fillStyle='#fff'
          }
        }
        const stream = canvas.captureStream(5)
        window.__flowShareCanvas = canvas
        window.__flowShareTrack = stream.getVideoTracks()[0]
        return stream
      }
    }
  },width,height)
}

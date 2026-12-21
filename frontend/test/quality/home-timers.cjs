// Read from Node so that the observation itself creates no page timers.
// Do not use a room-wide maximum or inflate a single seat's baseline.
async function measureHome(read,sleep){
  let previous,steady=0
  await sleep(700)
  for(let i=0;i<18;i++){
    if(i)await sleep(200)
    const row=await read()
    if(!row.visible||!row.online){
      steady=0
      continue
    }
    steady=previous?.timers===row.timers&&previous?.intervals===row.intervals?steady+1:1
    if(steady===5)return row
    previous=row
  }
  throw Error('unstable home timers')
}

function timerProblem(row){
  const {baseline,timers,baselineIntervals,intervals}=row
  if(![baseline,timers].every(n=>Number.isSafeInteger(n)&&n>=0)||timers>baseline)return true
  if(!('baselineIntervals' in row||'intervals' in row))return false // older logs
  if(!Number.isSafeInteger(intervals)||!Number.isSafeInteger(baselineIntervals)||
    intervals<0||baselineIntervals<0||intervals>timers||baselineIntervals>baseline)return true
  return intervals>baselineIntervals||timers-intervals>baseline-baselineIntervals
}

module.exports={measureHome,timerProblem}

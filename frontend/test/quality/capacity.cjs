// Admission only. Never pause an active meeting or drop a sample to wait for RAM.
const os=require('node:os')
const {execFileSync}=require('node:child_process')
const {setTimeout:delay}=require('node:timers/promises')

function read(command,args){
  return execFileSync(command,args,{encoding:'utf8',timeout:15000,stdio:['ignore','pipe','ignore']}).trim()
}
function resources(){
  const [one,five]=os.loadavg()
  const cpus=os.cpus().length
  if(process.platform==='darwin'){
    const pressure=Number(read('/usr/sbin/sysctl',['-n','kern.memorystatus_vm_pressure_level']))
    const free=Number(read('/usr/bin/memory_pressure',['-Q']).match(/(\d+)%/)?.[1])
    return {one,five,cpus,free,pressure}
  }
  const available=process.platform==='linux'
    ?Number(require('node:fs').readFileSync('/proc/meminfo','utf8').match(/MemAvailable:\s+(\d+)/)?.[1])*1024
    :os.freemem()
  return {one,five,cpus,free:100*available/os.totalmem(),pressure:1}
}
function eligible({one,five,cpus,free,pressure},seats){
  return pressure===1 && cpus>0 && one<=2.5*cpus && five<=3*cpus &&
    free>=(seats>=50?45:seats>=20?40:35)
}
// An older, already running matrix may still submit multiple rooms at once.
// Its smaller sibling takes priority. No process is signalled or modified.
function earlierSeat(seats){
  if(seats<=2 || process.platform==='win32')return false
  return read('/bin/ps',['-ax','-o','ppid=,command=']).split('\n').some(line=>{
    const match=line.match(/^\s*(\d+)\s+.*?test\/quality\/soak\.cjs\s+.*?--seats=(\d+)\b/)
    return match && Number(match[1])===process.ppid && Number(match[2])<seats
  })
}
function probe(seats){
  try {
    const sample=resources()
    return {...sample,ready:eligible(sample,seats)&&!earlierSeat(seats)}
  }catch{return {ready:false,reason:'capacity unavailable'}}
}
async function waitForCapacity(seats,check=probe,sleep=delay,now=Date.now){
  let steady=0,previous
  while(true){
    const sample=check(seats)
    const at=now()
    // Separate maintenance wakes can be tens of minutes apart. A delayed
    // probe starts a fresh sequence instead of admitting a room on wake.
    if(previous!==undefined && (at<previous || at-previous>90000))steady=0
    previous=at
    steady=sample.ready?steady+1:0
    if(steady>=3)return sample
    await sleep(60000)
  }
}
module.exports={eligible,probe,waitForCapacity}
if(require.main===module){
  const seats=Number(process.argv.find(s=>s.startsWith('--seats='))?.split('=')[1]||50)
  if(!Number.isInteger(seats)||seats<=0)throw Error('invalid seat count')
  if(process.argv.includes('--wait'))waitForCapacity(seats).then(s=>console.log(JSON.stringify(s)))
  else console.log(JSON.stringify(probe(seats)))
}

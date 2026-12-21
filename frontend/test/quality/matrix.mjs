import {groups} from './loads.mjs'
// Example from frontend: node test/quality/matrix.mjs ../output/quality-runs/night
// A finite queue, no machine-wide settings, no extra network configuration.
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {mkdir,open,readFile,writeFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {summarize} from './summarize.mjs'
import assert from 'node:assert/strict'
const dir=resolve(process.argv[2]||'../output/quality-runs/'+Date.now())
await mkdir(dir,{recursive:true,mode:0o700})
const names=new Set(process.argv.slice(3))
const selected=groups.filter(([name])=>!names.size||names.has(name))
assert(!names.size||selected.length===names.size,'unknown run')
async function run([name,seats,ticks,...extras]){
  const file=resolve(dir,name+'.log')
  const log=await open(file,'wx',0o600)
  try{
    const args=['test/quality/soak.cjs','--share','--background','--seats='+seats,...extras.map(x=>'--'+x)]
    if(ticks===180)args.push('--180')
    const proc=spawn(process.execPath,args,{stdio:['ignore',log.fd,log.fd]})
    console.log(new Date().toISOString(),'start',name,proc.pid)
    const [code]=await once(proc,'close')
    const rows=(await readFile(file,'utf8')).trim().split('\n').map(line=>{
      try{return JSON.parse(line)}catch{return null}
    })
    const report=summarize(rows,{seats,ticks,hosted:seats===50,share:true,background:true,extras,strict:true})
    report.ok=report.ok&&code===0
    console.log(new Date().toISOString(),name,report.ok?'PASS':'FAIL',report.problems.slice(0,4))
    await writeFile(resolve(dir,name+'.json'),JSON.stringify(report,null,2))
    await writeFile(resolve(dir,name+'.exit'),report.ok?'0':'1')
    if(!report.ok)process.exitCode=1
  }finally{await log.close()}
}
// Each room gets a fresh capacity check after the preceding browser closes.
for(const group of selected)await run(group)

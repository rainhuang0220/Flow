// Recompute all finished runs from raw samples. A running job has no verdict.
// --mixed-visibility describes a run with foreground and background phases.
import {groups} from './loads.mjs'
import {coverage,progress,summarize} from './summarize.mjs'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import assert from 'node:assert/strict'
const [, ,dir,...flags]=process.argv
assert(dir,'provide the output directory from matrix.mjs')
const mixed=new Set(flags.map(f=>f.match(/^--mixed-visibility=(.+)$/)?.[1]))
for(const name of mixed)assert(groups.some(g=>g[0]===name),'unknown visibility flag')
async function read(name){
  try{return (await readFile(resolve(dir,name),'utf8')).trim()}
  catch(e){if(e.code==='ENOENT')return null;throw e}
}
for(const [name,seats,ticks,...extras] of groups){
  const exit=await read(name+'.exit')
  const log=await read(name+'.log')
  const rows=log?log.split('\n').map(line=>{try{return JSON.parse(line)}catch{return null}}):[]
  const samples=rows.filter(r=>Number.isInteger(r?.tick))
  const scope=rows.length?coverage(rows):null
  const summary={name,seats,ticks,samples:samples.length,visible:samples.filter(r=>r.hidden===0).length,
    coverage:scope,extras,unverified:scope==='legacy-aggregate'?['individual audio','between-sample continuity',...extras]:[]}
  const options={seats,ticks,hosted:seats===50,share:true,background:!mixed.has(name),extras}
  if(exit===null){
    const report=progress(rows,options)
    console.log(JSON.stringify({...summary,state:log===null?'pending':'incomplete',
      growth:report.maxGrowth,freezeSeconds:report.maxFreezeSeconds,heap:report.maxHeapBytes,
      problems:report.problems.slice(0,6)}))
    continue
  }
  const report=summarize(rows,options)
  const passed=exit==='0'&&report.ok
  console.log(JSON.stringify({...summary,state:passed?'passed':'failed',exit,
    growth:report.maxGrowth,freezeSeconds:report.maxFreezeSeconds,heap:report.maxHeapBytes,
    problems:report.problems.slice(0,6)}))
  if(!passed)process.exitCode=1
}

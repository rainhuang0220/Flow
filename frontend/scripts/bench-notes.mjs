// Synthetic, inspectable regression cases. Each pair is a verbatim row and
// a hand label for inclusion. Neither ASR nor a blinded human study.
import { extractMinutes } from '../src/captions/text.js'
import { execFileSync } from 'node:child_process'
const original = execFileSync('git',['show','ef32bfd:frontend/src/captions/text.js'],{encoding:'utf8'})
const old = await import('data:text/javascript;base64,'+Buffer.from(original).toString('base64'))
const cases=[
  [['能看到共享吗？',false],['那小林周五交一版，先只测安卓。',true],['预算从三千改到八百。',true],['好，就按刚才第二张图走。',true]],
  [['这个方案我不同意。',true],['先别提交。',true],['听得到吗？',false],['好，谢谢。',false]],
  [...Array.from({length:12},(_,i)=>['第'+(i+1)+'页可以看到吗？',false]),['最终决定，周五由小林负责提交安卓版本。',true]],
  [['请稍等，我切一下屏幕。',false],['改为周四上午演示。',true],['图三纵轴缺单位。',true],['把颜色调浅一点。',true]],
  [['Can you hear me?',false],['Do not send the old slides.',true],['Please deliver the PDF by Friday.',true],['It is a sunny day.',false]]
]
// Written after rule changes. Report separately to avoid counting repeated
// device checks as independent evidence about other kinds of conversation.
const challenge=[
  [['画面有点卡。',false],['这条蓝线代表江北校区。',false],['把图例挪到右边。',true],['颜色保持原样。',true],['小陈下班前给我一张高清图。',true]],
  [['周三我在北京出差。',false],['咱们这次一共来了六个人。',false],['原定发布取消。',true],['等小吴点头再发。',true],['我来补一份清单。',true]],
  [['谢谢大家。',false],['Can you hear us now?',false],['The second draft is obsolete.',true],['We agreed to ship version three.',true],['Do not publish before review.',true]],
  [['需要我放大一点吗？',false],['现在能看到吗？',false],['就按修订版的表格走。',true],['请把旧链接撤掉。',true],['不是这个窗口，稍等。',false]]
]
for (const [set,groups] of [['development',cases],['challenge',challenge]]) {
  for(const [name,method] of [['ef32bfd',old.extractMinutes],['working tree',extractMinutes]]){
    const missed=[],extra=[]
    let hit=0,correctNegative=0
    for(const items of groups){
      const {highlights}=method(items.map(([text],id)=>({text,id,kind:'segment'})))
      items.forEach(([text,expected],i)=>{
        const result=highlights.includes(i)
        if(result!==expected)(result?extra:missed).push(text)
        else if(result)hit++
        else correctNegative++
      })
    }
    console.log(JSON.stringify({set,name,hit,correctNegative,missed,extra},null,2))
  }
}

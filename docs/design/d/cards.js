// R0 试桌片段。只模拟本机所见的公开事件与本人操作，不发牌、不写账。
(() => {
  const art = {
    灯塔: '<path d="M38 36L10 26v16zm24 0 28-10v16z" fill="#ffdb8c"/><path d="M50 8v12m-13 8 13-10 13 10zm3 4h20v13H40zM34 84l8-38h16l8 38z" fill="#fffbeb"/><path d="M40 57h20l3 12H37zM34 44h32" fill="#cf5233"/>',
    风帆: '<path d="M50 14v57M12 70h76L77 83H26z" fill="#7f3730"/><path fill="#fff6d5" d="M44 22Q36 48 14 64h30zM56 30v34h29Q63 53 56 30Z"/><path d="M51 12l22 7-22 6" fill="#db4e2a"/>',
    海螺: '<path d="M14 60Q4 30 35 22T78 40L91 78 56 70Q20 83 14 60Z" fill="#ffa173"/><path d="M55 70Q79 39 48 33T26 56Q34 69 45 55T38 45M62 65l9-10M69 69l7-7" fill="none"/>',
    转管: '<path d="M19 80V52Q19 30 43 30H64V17L87 40 64 63V50H45Q39 50 39 56V80Z" fill="#ffdb87"/><path d="M14 79h30M49 24v31"/>',
    隔热片: '<path d="M50 12Q64 24 81 24 82 74 50 87 18 74 19 24 37 24 50 12Z" fill="#ffecba"/><path d="M34 47l11 13 22-22" fill="none" stroke-width="7"/>',
    暗钉: '<path fill="#fff6dc" d="M26 12L70 56 59 64 29 90 42 48 18 21z"/><path d="M58 18v15m-8-8h17M76 70v12m-7-6h14"/>',
    水阀: '<circle cx="50" cy="50" r="32" fill="#b2e7e0"/><path d="M27 27l46 46m0-46L27 73M18 50h64M50 18v64"/><circle cx="50" cy="50" r="11" fill="#ffedc1"/>'
  }
  function print(name) {
    const color = {灯塔:'#6699ab',风帆:'#74c1bf',海螺:'#e6ac7c',转管:'#db8450',隔热片:'#6aa497',暗钉:'#b18998',水阀:'#65b4cd'}[name]
    return `<svg aria-hidden="true" viewBox="0 0 100 100" stroke="#163e3c" stroke-width="3" stroke-linejoin="round" stroke-linecap="round">
      <circle cx="50" cy="50" r="47" fill="${color}" stroke="none"/>
      <circle cx="30" cy="33" r="13" fill="#fff1b1" stroke="none"/>
      ${art[name]}
      ${['灯塔','风帆','海螺'].includes(name)?'<path d="M15 78q9-8 18 0t18 0t18 0 16 0Q50 116 15 78" fill="#1c7975"/><path stroke="#fff9e1" d="M35 87q6-4 13 0t14 0" fill="none"/>':''}
    </svg>`
  }
  const label = {转管:'热度 +2 · 转移',隔热片:'假埋伏 / 反制',暗钉:'热度 +1 · 埋伏',水阀:'热度 −2'}
  function cargo(name) {
    return `<span class="ct-paper">${print(name)}<strong>${name}</strong>${label[name]?`<small>${label[name]}</small>`:''}</span>`
  }
  const back = '<span class="ct-back" aria-label="牌背"><i>✦</i></span>'
  function poker(name) {
    const [rank,suit] = name.split('/')
    return `<span class="ct-poker ${'♥♦'.includes(suit)?'ct-red':''}"><strong>${rank}<i>${suit}</i></strong><b>${suit}</b></span>`
  }
  // 本例只发 3 到 K，顺子、连对、飞机和可用带牌均可拆出。
  function shape(cards) {
    const ranks = cards.map(c=>'3456789TJQK'.indexOf(c.split('/')[0].replace('10','T')))
    const unique = [...new Set(ranks)]
    const groups = unique.map(r=>ranks.filter(x=>x===r).length)
    const n = cards.length
    const seq = arr=>arr.length && arr[0]-arr.at(-1)===arr.length-1
    if (!n) return ''
    if (unique.length===1) return ['','单张','对子','三张'][n]
    if(seq(unique) && groups.every(c=>c===1) && n>=5) return '顺子'
    if(seq(unique) && groups.every(c=>c===2) && n>=6) return '连对'
    const plane=unique.filter((r,i)=>groups[i]===3)
    if(seq(plane)) {
      if(plane.length===1) return n===4?'三带一':n===5 && groups.includes(2)?'三带二':''
      if(n===plane.length*3) return '飞机'
      if(n===plane.length*4) return '飞机带单'
      if(n===plane.length*5 && !groups.includes(1)) return '飞机带对'
    }
    return ''
  }

  window.cardsTable = function(game,host,api) {
    const bluff=game===0, bomb=game===1, ddz=game===2
    const table=document.createElement('section')
    table.className=`ct-table ct-g${game}`
    host.replaceChildren(table)
    const view=api.readOnly || api.eliminated
    const names=[view&&!api.eliminated?'青松':api.nickname||'阿沐','橘子汽水','柴柴不困','白团子']
    const hp=[api.eliminated?0:bomb?1:2,bomb?1:2,1,1], stamps=[4,4,4,3]
    const picked=new Set()
    const sound=api.sound
    let step, hand=[], actor=0, seconds=0, timeout, timer, deadline, expiredAt, frozenAt=null, answer, ended=false, drag, note='', middle='', actions=[]
    let heat=3, count=3, lord=-1, multi=1, second=1, exposed='', enemyCards=17
    const choice=(title,run,disabled=false)=>({title,run,disabled})
    function seat(i) {
      const alive=ddz||hp[i]
      const extra=ddz?(lord<0?'待叫抢':lord===i?'地主':'农民')+' · '+(i===lord && i!==0?enemyCards+3:i?17:view?17:hand.length)+' 张':
        !alive?'已淘汰':bomb?'耐热 '+hp[i]+' · '+(i?count:view?3:hand.length)+' 张':stamps[i]+' 章'
      return `<div class="ct-seat ct-s${i} ${i===actor?'ct-active':''} ${alive?'':'ct-out'}">
        ${api.avatar(i)}<div><b>${names[i]}${i===0&&(!view||api.eliminated)?' · 你':''}</b>
        <small>${!ddz&&alive?`<span aria-label="${bomb?'耐热':'耐心'}${hp[i]}">${'♥'.repeat(hp[i])}${'♡'.repeat(2-hp[i])}</span> `:''}${extra}</small></div></div>`
    }
    function info() {
      if (bluff) return '<b>第 5 / 5 轮</b><span>急件　灯塔　风帆　海螺　灯塔　<em>风帆</em></span>'
      if (bomb) return '<b>第 6 / 6 轮</b><span>双人决胜</span>'
      return `<b>${lord<0?'叫抢阶段':(lord?names[lord]:'你')+' · 地主'}</b><span>${lord<0?'抢地主翻倍':(lord?'你':'橘子汽水')+' ×'+multi+'　柴柴不困 ×'+second}</span>`
    }
    function face() {
      if(bomb) return `<div class="ct-heat"><div>${[1,2,3,4,5].map(i=>`<i class="${i<=heat?'ct-lit':''}"></i>`).join('')}</div><strong>热度 ${heat} <span>/ 5</span></strong><small>达到 5 触发危机</small></div>`
      if(ddz) return `<div class="ct-floor">${!exposed?back.repeat(3):exposed}</div>`
      return `<div class="ct-show ${exposed?'ct-flip':''}">${exposed?cargo(exposed):actor===0&&step==='send'?cargo('风帆'):back}</div>`
    }
    function show() {
      drag=null
      const desks=bluff?[1,2,3]:bomb?[1]:[1,2]
      const canPick=['send','play','tools'].includes(step)
      const previous=table.querySelector(':focus-visible')
      table.innerHTML=`<div class="ct-field">
        <header class="ct-info">${info()}</header>
        <div class="ct-rivals">${desks.map(seat).join('')}</div>
        <div class="ct-center">${face()}<div aria-live="polite" class="ct-title">${middle}</div></div>
        <div class="ct-turn"><time>${seconds}</time><span>${note}</span></div>
        <div class="ct-bottom">${seat(0)}
        ${view?`<div class="ct-public">${api.eliminated?'你已淘汰':'正在观战'} · 仅显示公开信息</div>`:
          `<div class="ct-hand" style="--n:${hand.length}">${hand.map((c,i)=>`<button type="button" data-card="${i}" ${canPick?'':'disabled'} aria-pressed="${picked.has(i)}">${ddz?poker(c):cargo(c)}</button>`).join('')}</div>`}
        </div>
        <div class="ct-actions"></div>
      </div>`
      update()
      if(previous && !view) table.querySelector('button:not(:disabled)')?.focus({preventScroll:true})
    }
    function update() {
      const cards=hand.filter((c,i)=>picked.has(i))
      const empty=!cards.length
      if(step==='send') actions=[
        choice('报普通 · 1 章',()=>send(false),empty),choice('报急件 · 2 章',()=>send(true),empty)]
      if(step==='tools') actions=[
        choice('推表 +2',()=>tool()),choice(empty?'使用工具':cards[0]==='转管'?'转给'+names[1]:cards[0]==='隔热片'?'布置假埋伏':'布置暗钉',()=>tool(cards[0]),empty)]
      if(step==='play') {
        const type=shape(cards)
        table.querySelector('.ct-turn span').textContent=empty?note:type?`${type} · 已选 ${cards.length} 张`:'当前组合不成牌型'
        actions=[choice('撤选',()=>{picked.clear();update()},empty),choice('出牌',()=>play(cards,type),!type)]
      }
      table.querySelectorAll('[data-card]').forEach((b,i)=>b.setAttribute('aria-pressed',picked.has(i)))
      table.querySelector('.ct-actions').innerHTML=actions.map(({title,disabled},i)=>`<button type="button" data-act="${i}" ${disabled?'disabled':''}>${title}</button>`).join('')
      table.querySelector('.ct-actions').classList.toggle('ct-response',!!answer)
      if(answer) refreshAnswer()
    }
    // 选择是本机草稿。确认只锁本人，手牌、倍率与公开提示等到收窗再变。
    function respond(mode,who,title,sub,duration,labels,resolve) {
      const options=labels.map((label,i)=>choice(label,()=>{
        answer.index=i
        refreshAnswer()
      }))
      options.push(choice('确认锁定',()=>{
        if(answer.index<0 || answer.locked) return
        answer.locked=true
        sound('confirm')
        refreshAnswer()
      }))
      stage(mode,who,title,sub,duration,()=>resolve(answer.locked && answer.index===1),options,{index:-1,locked:false})
    }
    function refreshAnswer() {
      table.querySelectorAll('[data-act]').forEach((b,i)=>{
        const lock=i===actions.length-1
        if(lock) b.dataset.lock=''
        else b.setAttribute('aria-pressed',i===answer.index)
        b.disabled=answer.locked || (lock && answer.index<0)
      })
      table.querySelector('.ct-turn span').textContent=answer.locked?
        actions[answer.index].title+' 已锁定 · 等待揭晓':note
    }
    function stage(mode,who,title,sub,duration,onTime,buttons=[],response=null) {
      if(api.relaxed&&['send','challenge','inspection','tools','counter','call','bid','double','follow','play'].includes(mode))duration*=2
      step=mode; actor=who; middle=title; note=sub; answer=response
      table.dataset.step=mode
      deadline=(expiredAt??Date.now())+duration*1000
      timeout=onTime; actions=buttons; seconds=duration?Math.ceil(duration):'·'; picked.clear()
      show()
      schedule()
    }
    // 绝对截止不随换端、弹窗或确认重置。后台回调迟到时按原截止推进后续片段。
    function schedule() {
      clearTimeout(timer)
      if(!timeout) return
      const left=deadline-Date.now()
      timer=setTimeout(sync,Math.max(0,left-(seconds-1)*1000))
    }
    function sync() {
      if(!table.isConnected || !timeout || frozenAt!==null) return
      while(timeout && Date.now()>=deadline) {
        const advance=timeout
        timeout=null
        expiredAt=deadline
        advance()
        expiredAt=null
        if(!table.isConnected || !timeout) return
      }
      const next=Math.ceil((deadline-Date.now())/1000)
      if(next!==seconds) {
        seconds=next
        table.querySelector('time').textContent=seconds
        if(seconds>0 && seconds<=3 && actions.length && !answer?.locked) sound('tick')
      }
      schedule()
    }
    api.redraw=()=>{
      sync()
      if(table.isConnected && !ended) show()
    }
    // 仅平台故障保护剩余时限，普通断线沿用开窗时的截止。
    api.fault=paused=>{
      if(ended || !table.isConnected || paused===(frozenAt!==null)) return
      if(paused) {
        sync()
        frozenAt=Date.now()
        clearTimeout(timer)
      } else {
        deadline+=Date.now()-frozenAt
        frozenAt=null
        api.redraw()
      }
    }
    function canAct() {
      if(ended || frozenAt!==null || (view&&!api.eliminated) || api.isPaused() || answer?.locked) return false
      if(timeout && Date.now()>=deadline) {sync();return false}
      return true
    }
    function finish(result,ratio,reason) {
      ended=true
      clearTimeout(timer)
      table.querySelectorAll('button').forEach(b=>b.disabled=true)
      api.finish(result,ratio,reason)
    }
    function select(index) {
      if(!ddz) picked.clear()
      if(drag) {
        picked.clear()
        for(const i of drag.start) picked.add(i)
        for(let i=Math.min(drag.from,index); i<=Math.max(drag.from,index); i++)
          drag.start.has(drag.from)?picked.delete(i):picked.add(i)
      } else if(picked.has(index)) picked.delete(index)
      else picked.add(index)
      sound(ddz?'ddzSelect':'select')
      update()
    }
    table.onpointerdown=e=>{
      const b=e.target.closest('[data-card]:enabled')
      if(!b || !ddz || !e.isPrimary || e.button!==0 || !canAct()) return
      const from=Number(b.dataset.card)
      b.setPointerCapture(e.pointerId)
      drag={from,to:from,start:new Set(picked),id:e.pointerId}
      select(from)
    }
    table.onpointermove=e=>{
      if(drag?.id!==e.pointerId || !canAct()) return
      const buttons=[...table.querySelectorAll('[data-card]')]
      const rects=buttons.map(b=>b.getBoundingClientRect())
      const secondRow=rects.findIndex(r=>r.top>rects[0].top+rects[0].height*.6)
      const start=secondRow>0 && e.clientY>=(rects[0].bottom+rects[secondRow].top)/2?secondRow:0
      const end=!start&&secondRow>0?secondRow:rects.length
      const index=Math.max(start,rects.findLastIndex((r,i)=>i<end && r.left<=e.clientX))
      if(index!==drag.to) {drag.to=index;select(index)}
    }
    table.onlostpointercapture=()=>{drag=null}
    // 滑牌后的触屏轻点可能只有指针事件。抬手仍在原按钮内才提交。
    table.onpointerup=e=>{
      if(e.pointerType!=='touch' || !e.isPrimary) return
      const button=e.target.closest('[data-act]:enabled')
      if(!button || !button.contains(document.elementFromPoint(e.clientX,e.clientY))) return
      button.click()
    }
    table.onclick=e=>{
      if(e.pointerType==='touch' && e.target.closest('[data-act]')) return
      if(!canAct()) return
      const b=e.target.closest('button:enabled')
      if(!b || !table.contains(b)) return
      if(b.hasAttribute('data-act')) actions[b.dataset.act].run()
      else if(!ddz||e.detail===0) {
        const i=Number(b.dataset.card)
        if(!ddz&&picked.has(i)) {picked.clear();update()}
        else select(i)
      }
    }
    table.onkeydown=e=>{
      if(!e.target.hasAttribute('data-card')) return
      if(['ArrowLeft','ArrowRight'].includes(e.key)) {
        e.preventDefault()
        const i=Number(e.target.dataset.card)+(e.key==='ArrowRight'?1:-1)
        table.querySelector(`[data-card="${i}"]`)?.focus()
      }
    }
    // 雾港验印，最后一轮。画面只在公开裁决时添加翻开的牌。
    // T06 试桌：柴柴先响应，橘子后响应。只公开从发货人下家起选中的一席。
    function inspector(sender,checks) {
      for(let distance=1;distance<hp.length;distance++) {
        const i=(sender+distance)%hp.length
        if(hp[i] && checks.includes(i)) return i
      }
    }
    function send(rush) {
      const mine=hand.splice([...picked][0],1)[0]
      sound('bluffPlay')
      stage('inspection',0,'你声明了'+(rush?'急件':'普通'),'已扣下'+mine+' · 等待验印',6,()=>{
        const chosen=inspector(0,[2,1])
        const honest=(mine==='风帆')===rush
        if(honest){stamps[0]+=rush?2:1;hp[chosen]--}
        else hp[0]--
        exposed=mine
        sound('bluffReveal')
        stage('reveal',chosen,names[chosen]+' 验货 · '+(honest?'属实':'虚报'),
          honest?'你获得 '+(rush?2:1)+' 章 · 对方耐心 −1':'你失去 1 点耐心',2.4,challenge)
      })
    }
    function challenge(sender=1) {
      exposed=''
      if(sender===1) hand.push('海螺')
      sound('turn')
      respond('challenge',sender,names[sender]+' 声明'+(sender===1?'急件':'普通'),
        '验错扣 1 点耐心 · 未锁定视为过',6,['过','质疑验货'],check=>verdict(sender,check))
    }
    function verdict(sender,check) {
      const rush=sender===1
      if(check) {
        hp[0]--
        if(!hp[0]) hand=[]
        exposed=rush?'风帆':'海螺'
      }
      stamps[sender]+=rush?2:1
      sound(check?'bluffChallenge':'bluffVerdict')
      const title=(rush?'急件':'普通')+(check?'属实':'过关')+' · 对方 +'+(rush?2:1)+' 章'
      stage('reveal',sender,title,
        check?hp[0]?'你验错了 · 耐心 −1':'耐心耗尽 · 你已淘汰':'无人验货 · 货签暗弃',2.1,()=>{
          if(!hp[0]) {sound('bluffOut');return api.eliminate({stamps,hp,exposed,sender,title})}
          if(sender<3) return challenge(sender+1)
          const win=stamps[0]===6 && hp[0]>hp[1]
          const draw=stamps[0]===6 && hp[0]===hp[1]
          finish(win?'win':draw?'draw':'loss',1,'第五轮结束 · 你有 '+stamps[0]+' 章，耐心 '+hp[0])
        })
    }
    // 引线工坊，双方各剩一次机会。
    function tool(c) {
      if(c) hand.splice([...picked][0],1)
      const transfer=c==='转管'
      heat+=!c||transfer?2:1
      sound('bombFuse')
      if(heat>=5 && !transfer) return counter(false)
      if(transfer) {
        stage('counter',1,'危机转给'+names[1],'等待对方反制',5,()=>blast(true))
      } else {
        stage('wait',1,'已布置埋伏 · 轮到对方','仅你知道是'+c,1.6,()=>{
          hand.push('水阀')
          heat+=c==='暗钉'?3:2
          count--
          counter(true)
        })
      }
    }
    function counter(fromOther) {
      sound('bombDanger')
      const shield=hand.includes('隔热片')
      respond('counter',0,fromOther?'对方翻开埋伏并转管':'推表触线 · 危机来袭',
        !shield?'没有隔热片 · 只能承受':fromOther?'隔热片可退回 · 超时承受':'隔热片可消除 · 超时承受',
        5,shield?['承受','使用隔热片']:['承受'],block=>{
          if(!block) return blast(false)
          hand.splice(hand.indexOf('隔热片'),1)
          sound('bombCounter')
          if(fromOther) return blast(true)
          heat=0
          hand.push('水阀')
          stage('wait',1,'危机解除 · 热度归零','轮到'+names[1]+' 推表',1.6,()=>{
            heat=2
            stage('wait',1,'第六轮结束','各剩一枚耐热标记',1.6,()=>finish('draw',1,'耐热相同 · 并列第一'))
          })
        })
    }
    function blast(win) {
      heat=0
      hp[win?1:0]=0
      if(!win) hand=[]
      sound('bombBlast')
      stage('wait',-1,(win?names[1]:'你')+' 耐热耗尽','热度归零 · 仅剩一人',1.6,()=>{
        if(win) finish('win',1,'对方出局 · 唯一存活')
        else {sound('bombOut');api.eliminate()}
      })
    }
    function bid(call) {
      if(!call) return decide(false)
      sound('ddzCall')
      multi=second=2
      stage('bid',0,names[1]+' 抢地主 · ×2',names[2]+' 不抢 · 你可以回抢',8,()=>decide(false),
        [choice('不抢',()=>decide(false)),choice('抢地主',()=>decide(true))])
    }
    function decide(mine) {
      sound(mine?'ddzBid':'ddzDeal')
      lord=mine?0:1
      if(mine) multi=second=4
      const extra=['K/♥','Q/♦','10/♠']
      if(mine) {
        hand.unshift(extra[0]);hand.splice(3,0,extra[1]);hand.splice(9,0,extra[2])
      }
      exposed=extra.map(poker).join('')
      respond('double',0,(lord?names[lord]:'你')+' 获得底牌','同时揭晓 · 未锁定不加倍',8,
        ['不加倍','加倍'],double)
    }
    function double(yes) {
      if(yes) {
        sound('ddzDouble')
        multi*=2
        if(!lord) second*=2
      }
      stage('wait',-1,yes?'你加倍 · 其余不加倍':'全桌不加倍','每边上限 ×16 · 地主首出',1.6,()=>{
        if(lord) {
          exposed=poker('3/♠')
          enemyCards--
          stage('follow',0,'地主出了单张 3',names[2]+' 不出 · 请跟牌',20,pass,[choice('不出',pass),choice('单张 K',()=>play([hand[0]],'单张'))])
        } else lead()
      })
    }
    function pass() {
      stage('wait',1,'地主重新领出','演示快进至地主出完',1.6,()=>finish('loss',multi*2,'地主春天 · 你方未出牌 · 两边倍率 ×'+multi*2+' / ×'+second*2))
    }
    function lead() {
      sound('turn')
      stage('play',0,'轮到你领出','点选或滑动连选 · 再点撤选',20,()=>play([hand.at(-1)],'单张'))
    }
    function play(cards,type) {
      hand=hand.filter(c=>!cards.includes(c))
      exposed=cards.map(poker).join('')
      sound('ddzPlay')
      if(!hand.length) {
        sound(lord?'ddzReverseSpring':'ddzSpring')
        stage('wait',0,type+' · 手牌出完',lord?'农民获胜 · 反春':'地主获胜 · 春天',1.4,
          ()=>finish('win',multi*2,(lord?'反春':'春天')+' · 两边倍率 ×'+multi*2+' / ×'+second*2))
      } else stage('wait',1,type+' · '+cards.length+' 张','其余两家不出',1.4,lead)
    }
    if(view) {
      if(bomb&&api.eliminated) heat=0
      const state=api.eliminated && api.publicState
      if(bluff && state) {
        Object.assign(stamps,state.stamps)
        Object.assign(hp,state.hp)
        exposed=state.exposed
      }
      stage('public',state?.sender??1,bluff?(state?.title||names[1]+' 声明急件'):bomb?api.eliminated?'对方存活':'轮到对方推表':'等待叫地主',
        api.eliminated?'牌局已转为只读':'仅展示公开桌面',0,null,
        api.eliminated?[choice('查看终局',()=>finish('loss',1,bomb?'耐热耗尽':'耐心耗尽'))]:[])
    } else if(bluff) {
      hand=['灯塔','风帆']
      stage('send',0,'本轮急件 · 风帆','选一张货签扣下，再声明货物',15,()=>{
        hand.shift();hp[0]--;sound('bluffVerdict')
        stage('wait',-1,'发货超时 · 暗弃','未得章 · 你的耐心 −1',2,challenge)
      })
    } else if(bomb) {
      hand=['暗钉','转管','隔热片']
      stage('tools',0,'轮到你操作','推表或选一张工具牌',15,()=>tool())
    } else {
      hand='K/♣ K/♠ Q/♥ Q/♣ J/♠ J/♦ J/♥ 10/♥ 9/♠ 9/♦ 8/♥ 8/♣ 7/♦ 6/♣ 5/♠ 4/♥ 3/♦'.split(' ')
      stage('call',0,'轮到你叫地主','三张底牌将在叫抢后揭晓',8,()=>bid(false),
        [choice('不叫',()=>bid(false)),choice('叫地主',()=>bid(true))])
    }
  }
})()

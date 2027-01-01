(() => {
  'use strict'
  const cn = '〇一二三四五六七八九'
  const names = ['阿沐', '橘子汽水', '柴柴不困', '白团子']
  const button = (id, label, style = '', locked = false, pressed) => `<button type="button" data-bid="${id}" class="bd-action ${style}"${pressed==null?'':` aria-pressed="${pressed}"`} ${locked ? 'disabled' : ''}>${label}</button>`

  window.boardsTable = (game, host, api) => {
    const board = document.createElement('div')
    board.className = 'bd-root'
    host.replaceChildren(board)
    let done = false
    const view = api.readOnly || api.eliminated
    function draw(html) {
      const active = board.contains(document.activeElement) && document.activeElement.dataset.bid
      board.innerHTML = html
      if (active) board.querySelector(`[data-bid="${active}"]`)?.focus({preventScroll:true})
    }
    function finish(...result) {
      if (done || view) return
      done = true
      api.finish(...result)
    }
    // 只有平台故障停钟。保留毫秒余量，普通断线和换端继续走原时限。
    let timer, stoppedAt = null, downtime = 0
    const now = () => (stoppedAt ?? Date.now()) - downtime
    const gameUI = game === 3 ? chess : mahjong
    const ui = gameUI({api, draw, view, finish, board, sc: game === 5, now})
    let chessBeat = now()+1000
    function pulse() {
      clearTimeout(timer)
      if (done || view || stoppedAt!==null || !board.isConnected) return
      let delay
      if (game===3) {
        while (!done && now()>=chessBeat) {
          chessBeat += 1000
          ui.tick()
        }
        delay = chessBeat-now()
      } else delay = ui.tick()
      if (!done) timer = setTimeout(pulse,Math.max(1,delay))
    }
    api.redraw = () => {
      pulse()
      if (!done && board.isConnected) ui.redraw()
    }
    api.fault = active => {
      if (done || view || !board.isConnected || active===(stoppedAt!==null)) return
      if (active) {
        stoppedAt = Date.now()
        clearTimeout(timer)
        board.inert = true
      } else {
        downtime += Date.now()-stoppedAt
        stoppedAt = null
        board.inert = false
        api.redraw()
      }
    }
    if (!view) {
      function act(id) {
        if (done || stoppedAt!==null || api.isPaused()) return
        ui.act(id)
        pulse()
      }
      board.onclick = e => {
        const target = e.target.closest('[data-bid]')
        if (target && board.contains(target) && !target.disabled) act(target.dataset.bid)
      }
      board.onkeydown = e => {
        if (e.key==='Escape') act('cancel')
      }
      pulse()
    }
  }

  function chess({api, draw, view, finish, board}) {
    // 仅演示初盘第一手和悔棋请求，对手的回应用固定片段展示。
    const start = ['车马象士将士象马车', '.........', '.炮.....炮.', '卒.卒.卒.卒.卒', '.........',
      '.........', '兵.兵.兵.兵.兵', '.炮.....炮.', '.........', '车马相仕帅仕相马车'].join('').split('')
    const initialMoves = {
      54:[45],56:[47],58:[49],60:[51],62:[53],
      64:[63,65,66,67,68,69,55,46,37,28,1,73],70:[69,68,67,66,65,71,61,52,43,34,7,79],
      81:[72,63],82:[63,65],83:[63,67],84:[76],85:[76],86:[76],87:[67,71],88:[69,71],89:[80,71],
    }
    const initial=api.relaxed?1200:600
    let pick, move, dialog = '', asked = false, red = initial, black = initial
    const lines = Array.from({length:10}, (_,i) => `M0 ${i*100}h800`).join('') +
      Array.from({length:9}, (_,i) => `M${i*100} 0v400M${i*100} 500v400`).join('')
    const stars = [19,25,27,29,31,33,35,54,56,58,60,62,64,70].map(i => {
      const x = i%9, y = Math.floor(i/9)
      return [-1,1].flatMap(dx => [-1,1].map(dy => x+dx < 0 || x+dx > 8 ? '' :
        `<path transform="translate(${x*100} ${y*100}) scale(${dx} ${dy})" d="M9 25V9H25"/>`)).join('')
    }).join('')
    const grid = `<svg viewBox="0 0 800 900" aria-hidden="true" class="bd-grid">
      <g stroke="#78431f" stroke-width="2.4" fill="none">
        <path d="${lines}M0 400v100M800 400v100M300 0l200 200M500 0L300 200M300 700l200 200M500 700L300 900"/>
        <rect x="-10" y="-10" width="820" height="920" stroke-width="5"/>${stars}
      </g>
      <g text-anchor="middle" font-weight="bold" font-size="60" fill="#854622">
        <text x="200" y="472">楚　河</text><text x="600" y="472">汉　界</text>
      </g></svg>`
    function clock(n) {
      return `${String(Math.floor(n/60)).padStart(2,'0')}:${String(n%60).padStart(2,'0')}`
    }
    function player(i) {
      return `<div class="bd-player bd-p${i} ${!!i===!!move ? 'bd-active':''}">${api.avatar(i)}
        <strong>${i ? names[1] : view ? '青松' : api.nickname||names[0]}</strong><span>${i ? '黑方' : '红方'}</span>
        <b class="bd-clock">${clock(i ? black : red)}</b></div>`
    }
    function render() {
      const cells = start.map((p,i) => {
        const on = move?.to === i
        const piece = move?.from === i ? '.' : on ? start[move.from] : p
        const target = initialMoves[pick]?.includes(i)
        const label = `${String.fromCharCode(97+i%9)}${9-Math.floor(i/9)}`
        const side = i >= 54 || on ? '红' : '黑'
        return `<button type="button" data-bid="${i}" aria-label="${label} ${piece==='.'?'空位':side+piece}${target?' 可落子':''}"
          class="bd-slot ${side==='红'?'bd-red':''} ${target?'bd-target':''} ${pick===i?'bd-pick':''} ${on?'bd-land':''}"
          ${view || move || dialog || !(target || initialMoves[i]) ? 'disabled':''}>
          ${piece==='.'?'':`<span>${piece}</span>`}</button>`
      }).join('')
      let msg = view ? '红方行棋' : move ? '等待黑方落子' : pick != null ? '点标记处落子，再点原位撤选' : '轮到你了，请选择红棋'
      if (dialog === 'undo') msg = '已申请悔棋，等待对方同意'
      if (dialog === 'give') msg = '认输后本局结束，确定认输？'
      const controls = dialog === 'give' ? button('cancel','取消')+button('yes','确认认输','bd-gold') :
        button('undo','悔棋','',!move || asked)+button('draw','求和','',!!move)+button('give','认输')
      draw(`<div class="bd-chess">
        <div class="bd-frame"><div class="bd-field">${grid}${cells}</div></div>
        ${player(1)}<div class="bd-progress"><small>第 1 回合　·　每步加 ${api.relaxed?10:5} 秒</small>
        <strong role="status">${msg}</strong></div>${player(0)}
        ${view?'':`<div class="bd-actions">${controls}</div>`}
      </div>`)
    }
    render()
    return {
      redraw: render,
      tick() {
        if (move) black--
        else red--
        if (red<=0) return finish('loss',1,'红方超时')
        if (dialog==='undo' && black<=move.accept) {
          red = initial
          black = initial
          move = null
          dialog = ''
          api.toast('对方同意悔棋，已还原棋盘和双方时间')
          api.sound('confirm')
          render()
        } else if (black<=initial-10 && !dialog) {
          finish('win',1,'黑方认输')
        } else board.querySelector('.bd-active .bd-clock').textContent = clock(move ? black : red)
      },
      act(id) {
        if (id==='cancel') {
          if (dialog==='give') dialog=''
          pick = null
          api.sound('cancel')
        } else if (id==='give') dialog = 'give'
        else if (id==='yes') return finish('loss',1,'红方认输')
        else if (id==='draw') return api.toast('第 25 回合结束后才能求和')
        else if (id==='undo') {
          asked = true
          dialog = 'undo'
          move.accept = black-2
        } else if (initialMoves[pick]?.includes(+id)) {
          move = {from:pick, to:+id}
          pick = null
          red += api.relaxed?10:5
          api.sound(start[id]==='.' ? 'chessMove' : 'chessCapture')
        } else if (initialMoves[id]) {
          pick = pick===+id ? null : +id
          api.sound(pick == null?'cancel':'select')
        }
        render()
      }
    }
  }

  const tileName = n => n>30 ? '东南西北中发白'[n-31] : cn[n%10]+'万筒条'[Math.floor(n/10)]
  function tile(n, style='') {
    const p = n%10
    const ink = '#153558', red = '#c43824', green = '#00734e'
    const dots = ['', '4','17','048','0268','02468','023568','0123568','023568','012345678'][p]
    let face
    if (n<10) face = `<text x="30" y="36" fill="${ink}" font-size="38">${cn[p]}</text>
      <text x="30" y="74" fill="${red}" font-size="42">万</text>`
    else if (n>30) face = n===37 ? `<rect x="11" y="11" width="38" height="58" rx="3" stroke="${ink}" stroke-width="5" fill="none"/>` :
      `<text x="30" y="58" fill="${n===35?red:n===36?green:ink}" font-size="51">${tileName(n)}</text>`
    else {
      const points = p===8 ? [[17,12],[43,12],[17,31],[43,31],[17,50],[43,50],[17,69],[43,69]] :
        [...dots].map(c => [30+(c%3-1)*(p<=5?14:17),40+(Math.floor(c/3)-1)*(p<=5?20:24)])
      face = points.map(([x,y],i) => {
        const color = p===5 && i===2 || p===7 && i<3 || p===9 && i>5 || p===3 && i===1 ? red :
          n>20 || p===2 && i===0 || p===3 && !i || p===6 && i>=2 || p===9 && i<3 ? green : ink
        const size = p===1 ? 2.7 : p<=3 ? 1.55 : p<=6 ? 1.26 : 1
        return `<g transform="translate(${x} ${y}) scale(${size})" fill="${color}">${n<20 ?
          `<circle r="7.8"/><circle r="4.6" stroke="#ffffe8" stroke-width="1.5"/><circle r="2" fill="${p===1?red:'#ffffe8'}"/>` :
          `<path d="M-5 -10H5L4 -1H6V1H4L5 10H-5L-4 1H-6V-1H-4Z"/><path d="M-2 -7V-2M-2 3V8" stroke="#ffffe8" stroke-width="1.6"/>`}</g>`
      }).join('')
    }
    return `<span class="bd-tile ${style}" title="${tileName(n)}"><svg aria-hidden="true" viewBox="0 0 60 80" font-weight="900" text-anchor="middle">${face}</svg></span>`
  }

  function mahjong({api, draw, view, finish, board, sc, now}) {
    const suit = n => Math.floor(n / 10)
    const suits = ['万','筒','条']
    const winds = '东南西北'
    const conflict = !sc && api.conflict
    const responses = conflict ? ['过','碰'] : sc ? ['过','碰','杠','胡'] : ['过','吃','碰','杠','胡']
    const timeScale = api.relaxed ? 2 : 1
    let stage, seconds, next, deadline, choice, locked
    let hand = [], picked = [], missing = -1, meld = [], rivers, wall, claim, drawn = false
    function go(key, time, onTime, start = now()) {
      stage = key
      deadline = start + time * 1000 * (key==='won' ? 1 : timeScale)
      seconds = Math.ceil((deadline-now())/1000)
      next = onTime
      picked = []
      choice = ''
      locked = false
      render()
    }

    // 固定样例按原截止逐窗推进，迟到的计时回调和换端重绘不重开窗口。
    function tick() {
      while (next && now()>=deadline) {
        const resolve = next
        next = null
        if (!locked) { picked = []; choice = '' }
        resolve(deadline)
      }
      if (!next) return
      const remaining = deadline-now()
      const left = Math.max(1,Math.ceil(remaining/1000))
      if (left!==seconds && stage!=='won') {
        board.querySelector('.bd-sec').textContent = left+'秒'
        if (left<=3 && !locked && !['won','wait','jump'].includes(stage)) api.sound('tick')
      }
      seconds = left
      return remaining-(left-1)*1000
    }

    // T05 固定为北家视角，东家打出三万。其他样例仍从上家的弃牌开始。
    function response(start) {
      const [a,b] = [0,10,20].filter(x=>suit(x)!==missing)
      claim = a+3
      if (!view) hand = conflict ? [1,3,3,6,9,14,15,16,27,28,29,35,35] :
        [a+1,a+2,claim,claim,claim,b+4,b+5,b+6,...(sc?[b+7,b+8,b+9,a+5,a+5]:[27,28,29,35,35])]
      rivers = [[9,7,29,21,11,26],[18,2,24,sc?16:32,19,8],[1,sc?6:36,17,8,9,21],[19,28,sc?27:31,11,25]]
      rivers[conflict?1:3].push(claim)
      wall = sc ? 32 : 60
      go(view?'watch':'respond',6,take,start)
    }
    function exchange(start) {
      const group = [0,1,2].map(s=>hand.map((n,i)=>suit(n)===s?i:-1).filter(i=>i>=0)).sort((a,b)=>a.length-b.length)[0]
      if (picked.length!==3) picked = group.slice(0,3)
      const v = (suit(hand[picked[0]])+1)%3*10
      hand = hand.filter((_,i)=>!picked.includes(i)).concat([v+6,v+7,v+8])
      api.sound('mjDraw')
      go('missing',10,choose,start)
    }
    function choose(start) {
      const count = s => hand.filter(n=>suit(n)===s).length
      missing = choice ? Number(choice[1]) : [0,1,2].sort((a,b)=>count(a)-count(b))[0]
      hand.sort((x,y)=>x-y)
      go('first',15,discard,start)
    }
    function take(start) {
      const key = choice || '过'
      if (conflict) {
        api.sound('mjHu')
        return finish('loss',1,'东家点炮 · 南家、西家双胡'+(key==='碰'?' · 你的碰未生效，未扣牌':''))
      }
      api.sound({吃:'mjChi',碰:'mjPeng',杠:'mjGang',胡:'mjHu',过:'mjDraw'}[key])
      if (key==='胡') {
        if (!sc) return finish('win',1,'北家点炮 · 普通胡')
        hand = []
        return go('won',5,()=>finish('win',2,'首胡带根 · 另两家已胡，血战结束'),start)
      }
      if (key!=='过') {
        meld = key==='吃' ? [1,2,3] : Array(key==='杠'?4:3).fill(claim)
        hand.splice(key==='吃'?0:2, meld.length-1)
        rivers[3].pop()
      }
      if (key==='过' || key==='杠') {
        drawn = true
        wall--
        hand.push(claim+6)
      }
      go('play',15,discard,start)
    }
    function allowed(n) {
      return suit(n)===missing || !hand.some(t=>suit(t)===missing)
    }
    function discard(start) {
      const index = picked[0] ?? (drawn ? hand.length-1 : hand.findIndex(allowed))
      rivers[0].push(hand.splice(index,1)[0])
      drawn = false
      api.sound('mjPlay')
      if (stage==='first') go('jump',6,response,start)
      else go('wait',6,()=>{
        const gang = meld.length===4
        api.sound('mjHu')
        if (sc) return finish('loss',3,(gang?'已直杠 · ':'')+'其余三家先后胡牌 · 血战结束')
        finish('loss',gang?2:1,gang?'南家胡牌 · 你杠上炮':'南家胡牌 · 你点炮')
      },start)
    }
    function seat(i) {
      const tag = sc && missing>=0 ? '缺'+suits[[missing,1,0,2][i]] : ''
      const wind = conflict ? (i+3)%4 : i
      return `<div class="bd-seat bd-seat${i}">${api.avatar(i)}<div><strong>${i?names[i]:view?'青松':api.nickname||names[0]}</strong>
        <small>${winds[wind]}${wind===0 ? ' · 庄':''} ${stage==='won'&&!i?'已胡':tag}</small></div></div>`
    }
    function render() {
      const playing = stage==='first'||stage==='play'
      const won = stage==='won'
      const chosen = choice && stage==='missing' ? '缺'+suits[choice[1]] : choice
      const label = locked ? (stage==='exchange' ? '换牌已锁定 · 等待交换' : chosen+'已锁定 · 等待揭晓') : choice ? '已选'+chosen+' · 再点撤选' : {
        exchange:`选三张同门牌　${picked.length} / 3`,
        missing:'对家换入三张，请定缺',
        first:hand.some(n=>suit(n)===missing)?`先打缺门 · ${suits[missing]}子`:'请选择一张牌',
        respond:`${conflict?'东家':'上家'}打出${tileName(claim)}`,
        play:drawn?`摸到${tileName(hand.at(-1))}`:`已${meld[0]===1?'吃':'碰'}牌，请出牌`,
        jump:'已出牌 · 等待其他玩家',
        wait:'已出牌 · 等待其他玩家',
        watch:'观战中 · 仅显示公开信息',
        won:'你已首胡 · 另三家继续血战'
      }[stage]
      const option = (id,text) => button(id,text,id==='胡'?'bd-gold':'',locked,choice===id)
      const confirm = button('confirm',locked?'锁定':'确认','bd-gold',locked||!choice)
      const controls = {
        exchange: button('cancel','重选','',locked||!picked.length)+button('swap',locked?'已锁定':'确认换牌','bd-gold',locked||picked.length!==3),
        missing:suits.map((s,i)=>option('s'+i,'缺'+s)).join('')+confirm,
        respond:responses.map(k=>option(k,k)).join('')+confirm,
        won:button('end','查看终局','bd-gold')
      }[stage] ?? (playing ? button('cancel','撤选','',!picked.length)+button('play','打出'+(picked.length?tileName(hand[picked[0]]):''),'bd-gold',!picked.length):'')
      const center = rivers.map((arr,i)=>`<div class="bd-bank bd-bank${i}">${arr.map((v,j)=>tile(v,
        j===arr.length-1 && (i===(conflict?1:3) && ['respond','watch','won'].includes(stage) || i===0 && ['wait','jump'].includes(stage)) ? 'bd-latest':'')).join('')}</div>`).join('')
      const own = view || won ? '' : hand.map((n,i)=>`<button type="button" data-bid="t${i}" aria-label="${tileName(n)}"
        aria-pressed="${picked.includes(i)}" ${locked||!playing&&stage!=='exchange'||!allowed(n)?'disabled':''}
        class="bd-handtile ${playing&&!allowed(n)?'bd-muted':''} ${stage==='missing'&&i>=11||drawn&&i===hand.length-1?'bd-new':''}">${tile(n)}</button>`).join('')
      draw(`<div class="bd-mahjong">
        <div class="bd-table">
          ${[1,2,3].map(seat).join('')}
          ${[1,2,3].map(i=>`<div class="bd-backs bd-backs${i}" aria-hidden="true">${'<i></i>'.repeat(13)}</div>`).join('')}
          <div class="bd-compass"><small>${sc?'血战到底':'大众麻将'}</small><b class="bd-sec">${view?'观战':won?'首胡':seconds+'秒'}</b><span>余 ${wall} 张</span>
            ${center}</div>
        </div>
        <div class="bd-hud">${seat(0)}<div class="bd-guide" role="status">${label}</div><div class="bd-actions">${controls}</div></div>
        ${view||won?'':`<div class="bd-hand">${own}${meld.length?`<div class="bd-meld">${meld.map(n=>tile(n)).join('')}</div>`:''}</div>`}
      </div>`)
    }
    if (sc && !view) {
      rivers = [[],[],[],[]]
      wall = 55
      hand = [1,2,3,3,3,14,15,16,17,18,19,22,25,29]
      go('exchange',20,exchange)
    } else {
      if (sc) missing = 2
      response()
    }
    return {
      redraw: render,
      tick,
      act(id) {
        if (!next || now()>=deadline) return
        if (locked) return
        if (id==='cancel') {
          picked = []
          choice = ''
        } else if (id==='end' && stage==='won') {
          return next()
        } else if (id==='play' && picked.length && (stage==='first'||stage==='play')) {
          return discard()
        } else if ((id==='swap' && stage==='exchange' && picked.length===3) || (id==='confirm' && choice)) {
          locked = true
          api.sound('confirm')
        } else if ((stage==='missing' && /^s[012]$/.test(id)) || (stage==='respond' && responses.includes(id))) {
          choice = id===choice ? '' : id
          api.sound(choice?'select':'cancel')
        } else if (id.startsWith('t')) {
          const i = +id.slice(1)
          if (picked.includes(i)) picked = picked.filter(x=>x!==i)
          else if (stage==='exchange') {
            if (picked.length===3) return api.toast('已选三张，点选中的牌可撤选')
            if (picked.length && suit(hand[picked[0]])!==suit(hand[i])) return api.toast('换出的三张牌须为同一门')
            picked.push(i)
          } else picked = [i]
          api.sound('select')
        } else return
        render()
      }
    }
  }

})()

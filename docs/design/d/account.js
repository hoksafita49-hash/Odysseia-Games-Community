(() => {
  'use strict'
  const titles = { profile:'个人资料', ranking:'排行榜', history:'我的战绩', wallet:'金币明细', settings:'设置', rules:'游戏规则' }
  const badges = ['雾港旅人','棋逢知己','工坊常客','竹林闲客']
  const guide = [
    ['4 人','声明 15 秒 · 质疑 6 秒','扣下货签，声明普通货或急件。你可以说谎，也可以赌别人不敢验货。',
      ['开局','《雾港验印》每人两张货签、两点耐心。首轮也可淘汰。五轮急件依次是灯塔、风帆、海螺、灯塔、风帆，其余图案是普通货。'],
      ['验印','无人验货就暗弃，急件得两章，普通货得一章。多人质疑时，从下家起选首位验货人。声明属实照常盖章，验货人扣一点耐心。被揭穿则不得章，发货人扣一点耐心。'],
      ['胜负','耐心耗尽就出局。仅剩一人时立即获胜。五轮结束后，存活者先比通行章，再比耐心，相同则并列。']],
    ['2–5 人','行动 15 秒 · 反制 5 秒','一起推高热度表，设法把危机留给对手。',
      ['开局','《引线工坊》随机首席，局内顺序固定，追加行动 8 秒。每人三张工具牌、两枚耐热标记，热度从零开始。每步推表加二，或打一张工具牌。常规回合结束时仍在局，且未终局，就补一张牌。'],
      ['工具与反制','水阀降二，转管升二且本步触线时转移危机。双齿升一，未触线须再行动一次。暗钉升一，目标下一常规行动前再升一。热度达到五触发危机，目标损失一枚耐热。隔热片可作假埋伏，也可挡下自身危机，或把转来的危机退回。危机只反制一次，处理后热度归零。'],
      ['胜负','耐热归零即出局。仅剩一席即胜。六轮后，存活者按耐热多少排名，相同则并列。']],
    ['3 人','叫抢、加倍各 8 秒 · 出牌 20 秒','地主独战两位农民，任意一名队友出完牌，全队就赢。',
      ['叫抢','一副牌共 54 张，每人 17 张，留三张底牌。先叫后抢，有人抢时首叫者可再抢一次。地主收底牌，三人暗选是否加倍，满 8 秒统一公开后由地主先出。一名农民退出只承担自己一边，队友不代赔。'],
      ['跟牌','同牌型、同长度，比较主体点数。顺子至少五连，连对至少三连，飞机至少两组三张。单翼可拆对，不可带双王或机身余牌。序列不含 2 和王。四张同点单独出是炸弹，可压普通牌，双王齐出最大。连续两家过，上一手出牌者重新领出。'],
      ['春天与反春','地主出完时两位农民均未成功出过牌，为春天。农民先出完且地主只成功出过一手，为反春。']],
    ['2 人','每方 10 分钟 · 每手加 5 秒','红方先行。将对手逼到无棋可走就赢。',
      ['走法','车走直线，马走日且不能蹩腿。炮隔一子吃子，象走田不过河，士和将帅不出九宫。兵卒过河后可横走，始终不能后退。'],
      ['应将','将帅不能在同一路无遮挡相对。被将军时必须解围，不能走出令己方仍被将军的棋。求和或撤回最近一手须对方同意，等待回复时棋钟继续。'],
      ['终局','将死、困毙、超时或认输判负。双方同意可和棋。终局后可按棋谱复盘。']],
    ['4 人','摸打 15 秒 · 响应 6 秒','万、筒、条和七种字牌，共 136 张。没有起胡番数限制。',
      ['摸打','庄家 14 张先出，闲家各 13 张。下家可吃同门顺子，字牌不能吃。碰用两张同牌，直杠用三张。杠后从牌墙尾部补牌。'],
      ['胡牌','四组顺子、刻子或杠，加一对将。也可无副露七对，四张同牌可当两对。普通胡、碰碰胡、七对分别从零、一、二番起算。自摸另加一番。'],
      ['优先与终局','等满 6 秒统一处理。先收齐所有胡，再判直杠或碰，最后判吃。允许一炮多响，仅补杠可被抢。首批胡牌即结束，最后一弃无人胡则荒牌。']],
    ['4 人','换牌 20 秒 · 定缺 10 秒 · 摸打 15 秒 · 响应 6 秒','只用万、筒、条，共 108 张。先换三张再定缺，不能吃牌。',
      ['清缺','每人暗选同一门的三张，确认后锁定。满 20 秒交换，累计 30 秒公布缺门。定缺后手里只要还有缺门牌，就必须先打缺门，不能碰、杠或胡。'],
      ['胡牌','四组面子加一对将，或无副露七对。胡优先于直杠或碰，允许一炮多响。放弃可胡的弃牌或补杠后，要到自己实际摸牌或杠补才能再胡别人的牌。'],
      ['血战到底','胡牌后退出摸打，其他玩家继续。只剩一名活跃玩家或牌墙耗尽时结清。荒牌依规则退税、查花猪及查叫。已锁定且裁定有效的胡牌仍计胜与收付，最终金币净额可能为负。']],
  ]
  const demo = [
    [0,300,'win','五轮结束，通行章最多',1,100],
    [3,0,'draw','双方同意和棋',1,0],
    [2,-100,'loss','地主先出完，农民落败',2,1600],
    [5,0,'win','七对首胡，血战结束',4,0],
    [1,-100,'loss','双人对局，耐热耗尽',1,100],
    [4,0,'win','普通胡，北家点炮',1,0],
  ].map(([game,delta,outcome,reason,multiplier,risk])=>({game,coin:!!risk,delta,outcome,reason,multiplier,risk}))
  const number = n => Number(n).toLocaleString('zh-CN')
  const signed = n => (n>0?'+':'')+number(n)
  const change = n => `<strong class="ac-value ${n<0?'ac-negative':''}">${signed(n)}</strong>`
  const result = {win:'胜利',loss:'失利',draw:'平局'}
  const notes = pairs => `<dl class="ac-notes">${pairs.map(([label,value])=>`<div><dt>${label}</dt><dd>${value}</dd></div>`).join('')}</dl>`

  window.accountPage = (page,host,api) => {
    const {names,icon,avatar,cover,profile:p,escape:esc} = api
    const root = document.createElement('section')
    root.className = 'ac-page'
    host.replaceChildren(root)
    const rows = p.history.length ? p.history : demo
    const sample = rows === demo
    let game = api.game, filter = -1, scope = 0, metric = 0, detail = -1
    const button = (key,label,style='btn',disabled=false) =>
      `<button type="button" data-ac="${key}" class="${style}" ${disabled?'disabled':''}>${label}</button>`
    const options = (labels,current,key) => `<div class="ac-options">${labels.map((label,i)=>
      `<button type="button" data-ac="${key}:${i}" aria-pressed="${current===i}">${label}</button>`).join('')}</div>`
    const picker = (value,all=false) => `<select class="ac-pick" aria-label="选择游戏">
      ${all?'<option value="-1">全部游戏</option>':''}
      ${names.map((name,i)=>`<option value="${i}" ${value===i?'selected':''}>${name}</option>`).join('')}</select>`
    const nav = (key,symbol,text=titles[key]) => button('go:'+key,icon(symbol)+`<span>${text}</span>`+icon('chevron-right'),'ac-link')
    function player() {
      return `<div class="ac-split">
        <div>
          <div class="ac-identity">${avatar(0)}<div><h2>${esc(p.name)}</h2><p>${esc(p.title)}</p></div></div>
          <p class="ac-caption">${icon('shield-check')} 头像和昵称来自 Discord</p>
          ${nav('wallet','coins','可用金币　'+number(p.balance))}
          ${nav('history','history')}${nav('ranking','trophy')}${nav('rules','book-open')}${nav('settings','settings')}
        </div>
        <div><h2>我的称号</h2><p class="ac-muted">选择一个称号，在房间里展示。</p>
          <div class="ac-badges">${badges.map((name,i)=>`<button type="button" data-ac="badge:${i}" aria-pressed="${p.title===name}">
            ${cover([0,3,1,5][i])}<span>${name}${p.title===name?icon('check')+'佩戴中':''}</span></button>`).join('')}</div>
        </div></div>`
    }
    function wallet() {
      const eligible = p.balance<100 && !p.relief
      return `<div class="ac-split"><div>
        <div class="ac-fund"><span>${icon('coins')} 可用金币</span><b>${number(p.balance)}</b><span>冻结中　0</span></div>
        <div class="ac-reward"><div><strong>每日签到</strong><small>每天领取 200 金币</small></div>
          ${button('sign',p.signed?'已签到':icon('calendar-check')+'签到 +200','btn primary',p.signed)}</div>
        <div class="ac-reward"><div><strong>每日救济</strong><small>无冻结且不足 100 时补至 300</small></div>
          ${button('relief',p.relief?'已领取':eligible?'领取 +'+(300-p.balance):'余额充足','btn soft',!eligible)}</div>
        <p class="ac-muted">每天北京时间零点重置。金币仅用于游戏，无法兑换或转让。</p>
        ${nav('history','history')}
      </div>
      <div><h2>金币流水</h2><p class="ac-muted">仅本人可见</p>
      <div class="ac-line ac-head"><span>来源</span><span>变动</span><span>变动后余额</span></div>
      ${p.ledger.length?p.ledger.map(r=>`<div class="ac-line"><b>${esc(r.label)}</b>${change(r.delta)}<span>${number(r.balance)}</span></div>`).join(''):'<p>暂无流水，完成签到后可在这里查看。</p>'}
      </div></div>`
    }
    function ranking() {
      const players = ['橘子汽水','柴柴不困','白团子','青松','一只海鸥在等风','阿沐']
      const labels = scope?['胜场','胜率','净收益']:['财富','本周净收益','本月净收益']
      const values = players.map((name,i)=>{
        const played = [92,76,120,55,68,46][i]+game*3
        const wins = [56,47,66,29,43,27][(i+game)%6] % (played-15)+15
        const score = scope?[wins,Math.round(wins/played*1000)/10,(wins*2-played)*50][metric]:
          [[6,5,4,3,2,1],[800,1200,600,720,930,440],[2410,3320,1690,2910,1640,1900]][metric][i]
        return {name,i,played,wins,score}
      }).sort((a,b)=>b.score-a.score)
      return `<div class="ac-rank">
        <div class="ac-bar">${options(['全平台','分游戏'],scope,'scope')}${scope?picker(game):''}</div>
        ${options(labels,metric,'metric')}
        <p class="ac-muted">示例榜单 · ${!scope&&!metric?'按财富排序，隐藏个人余额。':'私人房和免费局不进竞争榜，胜率榜暂按满 30 局展示。'}</p>
        <div class="ac-line ac-head"><span>名次</span><span>玩家</span><span>${!scope&&!metric?'':labels[metric]}</span></div>
        ${values.map(({name,i,played,wins,score},j)=>`<div class="ac-line ${i===5?'ac-self':''}">
          <b class="ac-order">${j&&score===values[j-1].score?values.findIndex(r=>r.score===score)+1:j+1}</b>
          <span class="ac-who">${avatar((i+1)%6)}<strong>${i===5?esc(p.name)+'（我）':name}</strong></span>
          ${scope&&metric===0?`<b>${wins} 胜</b>`:scope&&metric===1?`<b>${score}%<small>${wins} 胜 / ${played} 局</small></b>`:scope||metric?change(score):'<span></span>'}
          </div>`).join('')}
      </div>`
    }

    let step = 0
    function replay() {
      const pieces = ['车马象士将士象马车','.........','.炮.....炮.','卒.卒.卒.卒.卒','.........','.........','兵.兵.兵.兵.兵','.炮.....炮.','.........','车马相仕帅仕相马车'].join('').split('')
      const moves = [[70,67,'炮二平五'],[1,20,'马２进３'],[88,69,'马二进三'],[7,24,'马８进７']]
      for (const [from,to] of moves.slice(0,step)) {
        pieces[to] = pieces[from]
        pieces[from] = '.'
      }
      return `<div class="ac-review"><h3>棋谱复盘 · 开局示例</h3>
        <div class="ac-board">${pieces.map((c,i)=>`<span class="${i>=45?'ac-red':''} ${i===moves[step-1]?.[1]?'ac-last':''}">${c==='.'?'':c}</span>`).join('')}</div>
        <div class="ac-bar">${button('step:-1','上一步','btn',step===0)}<strong aria-live="polite">${step?step+' · '+moves[step-1][2]:'初始局面'}</strong>${button('step:1','下一步','btn',step===moves.length)}</div>
      </div>`
    }
    function history() {
      const visible = rows.map((r,i)=>({...r,i})).filter(r=>filter===-1||r.game===filter)
      const wins = visible.filter(r=>r.outcome==='win').length
      const total = visible.reduce((sum,r)=>sum+(r.coin?r.delta:0),0)
      return `<div class="ac-bar">${picker(filter,true)}
        <span>${sample?'示例战绩 · ':''}${visible.length} 局　${wins} 胜　净收益 ${change(total)}</span></div>
        ${sample?'<p class="ac-muted">以下为示例，不计入钱包。完成一局后，这里将显示你的试玩记录。</p>':''}
        ${visible.map(r=>`
          <button type="button" class="ac-match" data-ac="detail:${r.i}" aria-expanded="${detail===r.i}">
            ${cover(r.game)}<span><b>${names[r.game]}</b><small>${r.coin?'金币局':'免费休闲'}</small></span>
            <span>${result[r.outcome]}</span>${r.coin?change(r.delta):'<span>—</span>'}${icon('chevron-right')}
          </button>${detail===r.i?`<div class="ac-detail">
          ${notes([['结束原因',esc(r.reason)],['竞争榜',r.coin&&r.ranked!==false?'公开金币局 · 待核验':'不计入'],['结算方式',r.coin?'金币局':'免费休闲，不结算金币'],
            ...(r.coin?[['局内依据',esc(r.edges||'× '+r.multiplier)],...(r.theory!=null?[['本人理论额',change(r.theory)]]:[]),['本局最高损失',number(r.risk)+' 金币'],['净变化',change(r.delta)]]:[])])}
          ${r.game===3?replay():''}</div>`:''}`).join('')||'<p>还没有这款游戏的对局记录。</p>'}`
    }
    function settings() {
      return `<div class="ac-split">
        <div><h2>界面与账户</h2>
          <label class="ac-toggle"><span>减弱动效<small>减少界面切换和出牌时的动画</small></span>
            <input type="checkbox" data-motion ${api.reduce?'checked':''}></label>
          <div class="ac-reward"><div class="ac-who">${avatar(0)}<b>${esc(p.name)}</b></div>
          ${button('logout',icon('log-out')+'退出登录','btn')}</div>
        </div>
        <div><h2>声音</h2>${window.audioKit.settingsHTML()}</div></div>`
    }
    function rules() {
      const [size,clock,intro,...parts] = guide[game]
      return `<div class="ac-split"><div>
        <div class="ac-rulelist">${names.map((name,i)=>`<button type="button" data-ac="game:${i}" aria-pressed="${game===i}">${cover(i)}<b>${name}</b>${icon('chevron-right')}</button>`).join('')}</div>
        </div><article class="ac-article">
          <p class="ac-caption">${icon('book-open')} 内测试桌 · 固定片段</p>
          <h2>${names[game]}</h2>
          <div class="ac-caption">${icon('users')}${size} ${icon('clock')}${clock}</div>
          <p><strong>${intro}</strong></p>
          ${parts.map(([heading,body],i)=>`<h3><span>0${i+1}</span>${heading}</h3><p>${body}</p>`).join('')}
        </article></div>`
    }
    function render() {
      const focus = root.contains(document.activeElement) && document.activeElement.dataset.ac
      const restorePicker = document.activeElement===root.querySelector('.ac-pick')
      root.innerHTML = `<div class="ac-top">${button('go:lobby',icon('arrow-left')+'返回大厅','ac-back')}
        <h1>${titles[page]}</h1></div>
        ${({profile:player,ranking,history,wallet,settings,rules})[page]()}`
      if (page==='settings') window.audioKit.bind(root)
      if (focus) root.querySelector(`[data-ac="${focus}"]`)?.focus({preventScroll:true})
      if (restorePicker) root.querySelector('.ac-pick')?.focus({preventScroll:true})
    }
    root.onchange = e => {
      if (e.target.matches('[data-motion]')) return api.motion(e.target.checked)
      if (!e.target.matches('.ac-pick')) return
      if (page==='history') { filter=Number(e.target.value); detail=-1 }
      else game=Number(e.target.value)
      render()
    }
    root.onclick = e => {
      const target=e.target.closest('[data-ac]')
      if (!target || target.disabled) return
      const [key,raw]=target.dataset.ac.split(':')
      const index=Number(raw)
      switch (key) {
        case 'go': return api.go(raw)
        case 'badge':
          p.title=badges[index]
          api.refresh()
          return api.toast('已佩戴「'+p.title+'」')
        case 'logout': return api.logout()
        case 'sign': case 'relief': return api.claim(key)
        case 'scope': scope=index; metric=0; break
        case 'metric': metric=index; break
        case 'detail': detail=detail===index?-1:index; step=0; break
        case 'step': step+=index; break
        case 'game': game=index; break
      }
      render()
    }
    render()
  }
})()

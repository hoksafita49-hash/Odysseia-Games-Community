(() => {
  'use strict'

  // 仅复现试桌片段和固定试算，所有金额均为静态样本。档位顺序同准备页。
  const tiers = [100, 200, 300, 400, 600, 800, 1200, 1600]
  const amount = n => n.toLocaleString('zh-CN', {signDisplay: 'exceptZero'})

  // 地主收款方向，列为地主、农民甲、农民乙。反春沿用同档同序的反号样本。
  const pairs = {
    '2/2': [[50,25,25], [100,50,50], [150,75,75], [200,100,100]],
    '4/2': [[75,50,25], [150,100,50], [225,150,75], [300,200,100]],
    '4/4': [[100,50,50], [200,100,100], [300,150,150], [400,200,200]],
    '8/4': [[100,67,33], [200,133,67], [300,200,100], [400,267,133], [600,400,200]],
    '8/8': [[100,50,50], [200,100,100], [300,150,150], [400,200,200], [600,300,300], [800,400,400]],
    '16/8': [[100,67,33], [200,133,67], [300,200,100], [400,267,133], [600,400,200], [800,533,267], [1200,800,400]],
    '16/16': [[100,50,50], [200,100,100], [300,150,150], [400,200,200], [600,300,300], [800,400,400], [1200,600,600], [1600,800,800]]
  }
  const unmatched = {delta:0, theory:0, limited:false, edges:'未匹配试桌样例', explanation:'此片段没有对应试算，跳过金额展示。'}

  function landlord(pair, tier, farmer, reverse) {
    const rows = pairs[pair]
    const [first, second] = pair.split('/')
    const full = rows.at(-1)
    const actual = rows[tier] || full
    const position = farmer ? 1 : 0
    const limited = actual !== full
    const remainder = ({
      67:'农民甲的余数较大，尾数 1 归甲。',
      133:'农民乙的余数较大，尾数 1 归乙。',
      267:'农民甲的余数较大，尾数 1 归甲。',
      533:'农民乙的余数较大，尾数 1 归乙。'
    })[actual[1]] || '没有余数。'
    const direction = reverse ? '收' : '付'
    const signed = value => farmer === reverse ? value : -value
    return {
      theory:signed(full[position]), delta:signed(actual[position]), limited,
      edges:`农民甲${farmer?'（你）':''} ×${first}、农民乙 ×${second}，分别${direction} ${actual[1]}、${actual[2]}。`,
      explanation:(limited ? '按本桌限额缩放。' : '两边均按原额结算。') + remainder
    }
  }

  window.settlementSample = (game, outcome, multiplier, reason, risk) => {
    const tier = tiers.indexOf(risk)
    if (risk && tier < 0) return unmatched
    const free = sample => risk ? sample : {...sample, delta:0, limited:false, explanation:'免费休闲，仅展示理论结果，不冻结、不收付。'}
    if (game === 2) {
      const match = reason.match(/两边倍率 ×(\d+) \/ ×(\d+)$/)
      if (!match || +match[1] !== multiplier) return unmatched
      const pair = match[1] + '/' + match[2]
      if (!pairs[pair]) return unmatched
      const farmer = reason.startsWith('反春') || reason.startsWith('地主春天')
      return free(landlord(pair, tier, farmer, farmer === (outcome === 'win')))
    }

    const fixed = (theory, edges, explanation = '本例不缩放，没有余数。', delta = theory) =>
      free({delta, theory, limited:delta !== theory, edges, explanation})
    if (game === 4 && reason.includes('双胡')) {
      const detail = risk === 100 ? '南家收 20，西家收 80。' : risk === 200 ? '南家收 40，西家收 160。' : '南家收 50，西家收 200。'
      return fixed(0, '东家点炮 · 南家 ×1、西家 ×4', (risk < 300 ? '按本桌限额缩放。' : '') + detail + '你未参与收付，没有余数。')
    }
    if (game === 4 && reason.includes('杠上炮')) return fixed(-100, '杠上炮 ×2 · 你付南家 100，直杠不另收分')
    if (game === 5 && reason.includes('已直杠')) return fixed(-100, '直杠收 100，杠上炮付 100，后两次点炮各付 50', '杠分保留，血战结束合并结算。没有余数。')
    if (game === 5 && outcome === 'loss' && risk === 100) {
      return fixed(-150, '三次普通点炮 · 理论各付 50', '限额 100，依样例结算序，南家先得尾数 1，三家分收 34、33、33。', -100)
    }
    const cases = [
      {win:[300, '四人桌 · 你独得第一'], draw:[100, '四人桌 · 两人并列第一，各得 100'], loss:[-100, '四人桌 · 未获第一']},
      {win:[100, '双人桌 · 第一名'], draw:[0, '双人桌 · 并列第一'], loss:[-100, '双人桌 · 第二名']},
      null,
      {win:[100, '红方胜 · 黑方付 100'], draw:[0, '双方议和'], loss:[-100, '黑方胜 · 红方付 100']},
      {win:[50, '普通胡 ×1 · 北家付 50'], loss:[-50, '普通胡 ×1 · 你付南家 50']},
      {win:[100, '带根 ×2 · 北家付 100', '首胡后不再参加后续摸打与收付。本例没有余数。'], loss:[-150, '三次普通点炮 · 你向三家各付 50']}
    ]
    const sample = cases[game]?.[outcome]
    return sample ? fixed(...sample) : unmatched
  }

  // 独立样例页只切换两档，不读取玩家资料，也不更改本局或演示钱包。
  const seats = ['地主', '农民甲', '农民乙']
  const mahjong = ['东家 A', '南家 B', '西家 C', '北家 D']
  const examples = {
    D01: {
      title:'斗地主 · 地主春天', role:0,
      detail:'农民甲抢，地主回抢，仅甲加倍。春天后甲 ×16、乙 ×8。',
      full:[1200,-800,-400], low:[100,-67,-33],
      why:'两边按 1/12 缩放。甲的余数较大，多付 1，合计付 67。'
    },
    D02: {
      title:'斗地主 · 农民反春', role:0,
      detail:'甲 ×16、乙 ×8。与 D01 同档同序，反春后逐席反号。',
      full:[-1200,800,400], low:[-100,67,33],
      why:'两边按 1/12 缩放。甲的余数较大，多收 1，合计收 67。'
    },
    D03: {
      title:'斗地主 · 队友保护', role:2,
      detail:'地主和乙加倍，甲 ×2、乙 ×4。甲单独退出，只结甲这一边。你受保护，不收付也不计胜负。',
      full:[100,-100,0], low:[25,-25,0],
      why:'甲按 1/4 支付 25，没有余数。'
    },
    D06: {
      title:'斗地主 · 揭示前退出', role:0,
      detail:'甲锁定加倍，乙在揭示前退出，整窗取消。甲 ×1 受保护，乙 ×1 单独付款。',
      full:[50,0,-50], low:[13,0,-13],
      why:'按 1/4 缩放后为 12.5。恰半向上，乙付 13，地主收 13。'
    },
    M03: {
      title:'大众麻将 · 三家付款', role:0, mahjong:true,
      detail:'清七对海底自摸，6 番封至 5 番，每家 ×32。限额约束每位付款人，你的收入为三家付款之和。',
      full:[4800,-1600,-1600,-1600], low:[300,-100,-100,-100],
      why:'三家各付 100，你合计收 300，没有余数。'
    },
    S01: {
      title:'四川麻将 · 首胡净负', role:1, mahjong:true,
      detail:'A 暗杠收三家各 100，再点炮付 B 50、C 100。D 自摸时只剩 A 付款 100。你已首胡，扣除杠分后仍净付 50。',
      full:[50,-50,0,0], low:[50,-50,0,0],
      why:'血战结束才合并结算。本例无需缩放，没有余数。'
    },
    D84: {
      title:'对照 · 农民 ×8 / ×4', role:1,
      detail:'地主春天。你是农民甲 ×8，乙 ×4。对照下一例，同一边的倍率相同，另一边不同。',
      full:[600,-400,-200], low:[100,-67,-33],
      why:'两边按 1/6 缩放。甲的余数较大，多付 1，合计付 67。'
    },
    D88: {
      title:'对照 · 农民 ×8 / ×8', role:1,
      detail:'地主春天。你是农民甲 ×8，乙也为 ×8。两边均摊总额。',
      full:[800,-400,-400], low:[100,-50,-50],
      why:'两边按 1/8 缩放。你与乙各付 50，没有余数。'
    }
  }

  function receipt(sample, risk) {
    const {role, full, low, detail, why} = sample
    const actual = risk === 100 ? low : full
    const labels = sample.mahjong ? mahjong : seats
    const delta = actual[role]
    return `<div class="st-total">
        <span>本人理论额<strong data-settle-theory>${amount(full[role])}</strong></span>
        <span aria-hidden="true">→</span>
        <span>本人实收<strong data-settle-delta>${amount(delta)}</strong></span>
      </div>
      <table aria-label="各席净额，单位金币">
        <thead><tr><th>席位</th><th>理论</th><th>实收</th></tr></thead>
        <tbody>${labels.map((label,i)=>`<tr ${role === i ? 'class="st-me"' : ''}>
          <th scope="row">${label}${role === i ? ' · 我' : ''}</th>
          <td>${amount(full[i])}</td><td>${amount(actual[i])}</td>
        </tr>`).join('')}</tbody>
      </table>
      <p>${detail}</p>
      <p>${risk === 100 ? why : '按理论原额收付，无需缩放，没有余数。'}</p>
      <button type="button" class="btn soft" data-settle-sound ${!delta || audioKit.muted ? 'disabled' : ''}>
        ${!delta ? '本人零额，无到账声' : audioKit.muted ? '已静音，无法试听' : '试听到账声'}
      </button>`
  }

  window.settlementExamples = () => `<section class="settlement-examples" aria-label="结算试算">
    <p>固定试算 · 不改变余额。余数按独立随机结算序处理，与座次无关，恢复沿用原序。</p>
    <select data-settle-case aria-label="选择结算样例">${Object.entries(examples).map(([id,sample])=>
      `<option value="${id}">${id}　${sample.title}</option>`).join('')}</select>
    <div class="st-risk" role="group" aria-label="单人最高损失">
      <span>单人限额</span>
      <button type="button" data-settle-risk="100" aria-pressed="true">100</button>
      <button type="button" data-settle-risk="1600" aria-pressed="false">1,600</button>
    </div>
    <div class="st-receipt" aria-live="polite">${receipt(examples.D01,100)}</div>
  </section>`

  function update(container) {
    const sample = examples[container.querySelector('[data-settle-case]').value]
    const risk = Number(container.querySelector('[data-settle-risk][aria-pressed="true"]').dataset.settleRisk)
    container.querySelector('.st-receipt').innerHTML = receipt(sample, risk)
  }
  document.addEventListener('change', event => {
    const select = event.target.closest('.settlement-examples [data-settle-case]')
    if (select) update(select.closest('.settlement-examples'))
  })
  document.addEventListener('click', event => {
    const button = event.target.closest('.settlement-examples button:enabled')
    if (!button) return
    const container = button.closest('.settlement-examples')
    if (button.hasAttribute('data-settle-sound')) {
      if (!audioKit.muted) audioKit.play('coins')
    } else if (button.hasAttribute('data-settle-risk')) {
      container.querySelectorAll('[data-settle-risk]').forEach(item => item.setAttribute('aria-pressed', item === button))
      update(container)
    }
  })
})()

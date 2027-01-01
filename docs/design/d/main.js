'use strict';
const root=document.querySelector('#app'),dlg=document.querySelector('#dialog'),sound=k=>audioKit.play(k);
const names=['欺诈牌局','炸弹派对','斗地主','中国象棋','大众麻将','四川麻将'],counts=[4,2,3,2,4,4],players=['阿沐','橘子汽水','柴柴不困','白团子','海獭先生','墨点'];
const esc=x=>String(x).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=x=>x.toLocaleString('zh-CN'),icon=k=>'<img class="icon" alt="" src="icons/'+k+'.svg">',av=i=>'<span aria-hidden="true" class="avatar" style="--i:'+i+'"></span>',cover=i=>'<span class="cover" aria-hidden="true" style="--x:'+i%2+';--y:'+Math.floor(i/2)+'"></span>';
const btn=(label,a,cl='',ic='',other='')=>`<button type="button" class="btn ${cl}" data-a="${a}" ${other}>${ic?icon(ic):''}${label}</button>`;
const ib=(k,title,a)=>btn('',a,'bare round',k,`aria-label="${title}" title="${title}"`);
const nav=(a,t,k)=>btn(t,a,'bare navlink '+(page===a?'active':''),k,page===a?'aria-current="page"':'');
const brand=()=>`<button class="brand" data-a="lobby">${icon('sailboat')}<span>Odysseia <em>Games</em></span></button>`;
const profile={name:'阿沐',title:'雾港旅人',balance:10000,signed:false,relief:false,ledger:[{label:'注册奖励',delta:10000,balance:10000}],history:[]};
let page='lobby',game=0,recent=0,logged=true,room=null,filter='全部',empty=false,invite='',reduce=matchMedia('(prefers-reduced-motion: reduce)').matches,toastTimer,focusBefore,queue=null,disconnected=false,readOnly=false,eliminated=false,last=null,cooldown=false,pending=null,loginError='',assigned=false;
function toast(text){let n=document.querySelector('#toast');n.textContent=text;n.classList.add('show');clearTimeout(toastTimer);toastTimer=setTimeout(()=>n.classList.remove('show'),2600)}
function closeModal(){if(dlg.open)dlg.close();if(focusBefore?.isConnected)focusBefore.focus({preventScroll:true})}
function modal(title,html){if(!dlg.open)focusBefore=document.activeElement;dlg.innerHTML=`<div class="modalHead"><h2 id="modal-title">${esc(title)}</h2>${disconnected||title===refusal?'':ib('x','关闭','close')}</div>${html}`;if(!dlg.open)dlg.showModal();dlg.scrollTop=0;(dlg.querySelector('select, input:not([type=checkbox])')||dlg.querySelector('button')).focus();sound('popup')}
const note=(s,k='shield-check')=>'<div class="note">'+icon(k)+'<span>'+s+'</span></div>';
const row=(a,b)=>`<div class="spec"><span>${a}</span><strong>${b}</strong></div>`;
const buttons=(...args)=>'<div class="actions">'+args.join('')+'</div>';
const title=(text,back='lobby')=>`<div class="subhead">${ib('arrow-left','返回',back)}<h1 tabindex="-1">${text}</h1></div>`;
const options=(list,val)=>list.map((s,i)=>`<option value="${i}" ${val===i?'selected':''}>${s}</option>`).join('');
function header(){return `<header><div class="wrap bar">${brand()}<nav>${nav('lobby','大厅','layout-grid')}${nav('rooms','公开房间','door-open')}${nav('ranking','排行榜','trophy')}${nav('history','我的战绩','history')}</nav>
<div class="tools">${btn('<span>'+fmt(profile.balance)+'</span>','wallet','bare funds','coins','aria-label="可用金币 '+fmt(profile.balance)+'，查看流水"')}${btn(profile.signed?'已签到':'签到','sign','soft sign',profile.signed?'check':'calendar-check',profile.signed?'disabled':'')}
<button class="person" data-a="profile" aria-label="个人资料，${esc(profile.name)}">${av(0)}<b>${esc(profile.name)}</b></button>${ib('settings','设置','settings')}</div></div></header>`}
function foot(){return `<footer class="wrap proto"><span>交互原型 · 模拟数据</span>${btn('体验场景','demo','bare','compass')}</footer>`}
function lobby(){return `<div class="heading"><h1 tabindex="-1">选择游戏</h1><div class="group">${btn('创建房间','create','soft','plus')}${btn('加入房间','join','','log-in')}</div></div>
<section class="grid" aria-label="六款游戏">${names.map((name,i)=>`<article class="item ${i===game?'chosen':''}"><button class="pick" data-a="pick:${i}" aria-pressed="${game===i}" aria-label="选择${name}">${cover(i)}${game===i?'<span class="selected">'+icon('check')+'</span>':''}</button>
<div class="caption">${i===recent?'<button class="recent" data-a="resume" aria-label="最近游玩，选择'+name+'的开局方式">'+icon('history')+'最近游玩</button>':''}<div><button class="gameName" data-a="pick:${i}">${name}</button><div class="meta">${i===1?'2–5':counts[i]} 人<span>·</span><button data-a="list:${i}">${empty?2:4} 桌可加入</button></div></div>
${game===i?btn('快速匹配','match','primary localMatch','zap'):ib('arrow-up-right','选择'+name,'pick:'+i)}</div></article>`).join('')}</section>
<section class="dock"><div class="current"><strong>${names[game]}</strong>${btn('游戏规则','rules','bare','book-open')}</div>
${buttons(btn('免费休闲','free','soft'),btn('金币快速匹配','gold','primary','coins'))}</section>`}
function rooms(){return `${title('公开房间')}<div class="filter"><select aria-label="按游戏筛选" id="roomGame">${options(names,game)}</select><div class="group">${['全部','免费休闲','金币局'].map(x=>btn(x,'filter:'+x,filter===x?'soft':'bare','','aria-pressed="'+(filter===x)+'"')).join('')}</div><div class="group">${btn('创建房间','create','primary','plus')}${btn('房间码加入','join','','key-round')}</div></div><div class="roomList">${[1,2,3,4].filter(i=>!(empty&&i%2)&&(filter==='全部'||filter===(i%2?'免费休闲':'金币局'))).map(i=>`<div class="openRoom"><span class="tableNo">#${4180+i*7}</span>${av(i)}<div class="host"><b>${players[i]}</b><small>${names[game]} · ${i%2?'免费休闲':'金币局'}</small></div><span>${Math.max(1,counts[game]-(i===3?2:1))} / ${counts[game]}</span>${btn('加入','enter:'+i,'soft')}</div>`).join('')||`<div class="blank"><h2>暂时没有免费桌</h2><p>可以创建一桌，请其他玩家加入。</p>${btn('创建免费房','newfree','primary')}</div>`}</div>
${buttons(btn('模拟'+(empty?'恢复桌位':'无免费桌'),'empty','bare'),btn('快速匹配','match','','zap'))}`}
function join(){modal('房间码加入',`<form id="codeForm"><label>房间码<input name="code" required maxlength="40" autocomplete="off" placeholder="输入或粘贴房间码"></label><label>演示密码（选填）<input name="pass" type="password" autocomplete="off" placeholder="请勿使用真实密码"></label><p class="hint">演示码 HARBOR。公开桌号不能用来进入私人房间。</p><div class="error" role="alert"></div>${buttons(btn('取消','close'),'<button class="btn primary">加入房间</button>')}</form>`)}
function create(free=false){modal('创建房间',`<form id="newRoom"><label>游戏<select name="game">${options(names,game)}</select></label><label>房间类型<select name="type" id="kind"><option value="private">私人房间</option><option value="public">公开房间</option></select></label>
<label>结算方式<select name="mode"><option value="free">免费休闲 · 不结算金币</option>${free?'':'<option value="coin">金币局 · 入场需 100 金币</option>'}</select></label>
<div id="privateOptions"><label>计时方案<select name="time"><option>标准计时</option><option>宽松计时（示例）</option></select></label><label>演示密码（选填）<input type="password" name="pass" autocomplete="off" maxlength="24" placeholder="仅供本次演示，请勿使用真实密码"></label><label class="toggle"><input name="watch" type="checkbox">允许受邀玩家观战</label></div>
${note('开局后房间条件锁定，核心规则和倍率不可修改。')}<div role="alert" class="error"></div>${buttons(btn('取消','close'),'<button class="btn primary">创建并进入</button>')}</form>`)}
function login(){return `<section class="login"><div class="loginCard">${cover(0)}<div>${brand()}<h1 tabindex="-1">${invite?'接受房间邀请':'登录游戏大厅'}</h1><p>使用 Discord 头像与昵称，验证社区服务器和身份组。此处仅模拟授权。</p>${loginError?'<p role="alert" class="error">'+loginError+'</p>':''}${btn(loginError?'重新验证':'使用 Discord 登录','auth','primary','log-in')}${buttons(btn('模拟准入失败','deny','bare'),btn('取消邀请','cancelInvite','bare','',''+(invite?'':'hidden')))}</div></div></section>`}
function chooseMode(){modal('快速匹配 · '+names[game],`<p>选中封面不会扣除金币。请先选择开局方式。</p><div class="choices">${btn('免费休闲<small>查看可加入的免费桌，不冻结金币</small>','free','soft')}${btn('金币匹配<small>进入本玩法唯一队列，准备前核对最高损失</small>','gold','primary')}</div>`)}
function low(){modal('可用金币不足',`<p>你有 ${fmt(profile.balance)} 金币。金币局至少需要 100 金币，入场不收费。</p>${buttons(btn('查看救济','wallet'),btn('免费休闲','free','primary'))}`)}
function queueView(){return `<div class="panel queue">${cover(game)}<small>金币匹配 · 标准计时</small><h1 tabindex="-1">正在寻找${names[game]}玩家</h1><p id="elapsed" role="timer">已等待 0 秒</p>${buttons(btn('取消匹配','cancelQueue'),btn('模拟匹配成功','assigned','primary'))}${btn('模拟取消时已分桌','race','bare')}</div>`}
function blocked(){
 if(!requireAccess())return true;
 if(cooldown){modal('暂时无法进入金币局',note('冷却期间不能匹配、进入或再开金币房。可直接加入免费桌或恢复原席。')+buttons(btn('返回','close'),btn('免费休闲','free','primary')));return true}
 if(profile.balance<100){low();return true}
 return false
}
// 预设数据仅模拟服务端向本人返回的报价和结算。正式页面不推算余额、档位或付款边。
const tiers=[100,200,300,400,600,800,1200,1600];
const maxRisk=[100,100,1600,100,1600,1600];
function offer(){let limit=maxRisk[game];return room.coin?(tiers.filter(n=>n<=Math.min(profile.balance,limit,room.cap)).pop()||0):0}
function enter(coin,opts={}){if(!requireAccess())return false;if(coin&&blocked())return;pending=null;room={coin,cap:1600,code:'',type:'公开房间',time:'标准计时',watch:true,people:counts[game],ready:false,changed:false,version:1,...opts};room.risk=offer();readOnly=eliminated=disconnected=false;sound('join');go('room')}
function readyRoom(){const n=room.people;return `<section class="waiting">${title('等待准备','leave')}<div class="roomCols"><div class="seats"><div class="roomArt">${cover(game)}<div><small>${room.type} · ${room.coin?'金币局':'免费休闲'}</small><h2>${names[game]}</h2><p>${n} 人桌 · ${room.time}</p></div></div>
${Array.from({length:n},(_,i)=>`<div class="seat">${av(i)}<div class="seatName"><span class="truncate" title="${esc(i?players[i]:profile.name)}">${esc(i?players[i]:profile.name)}</span>${!i?'（我）':''}${!i?'<small>'+esc(profile.title)+'</small>':''}</div><span class="tag">${i===n-1||room.changed?'待准备':i||room.ready?'已准备':'待准备'}</span></div>`).join('')}
${room.code?buttons(btn('邀请好友','invite','','copy'),btn('查看房间码','showcode','bare')):''}</div>
<div class="quote"><small>本局最高可能损失</small><div class="amount">${fmt(room.risk)} <small>金币</small></div>
${row('我的可用余额',fmt(profile.balance)+' 金币')}${row('观战',room.watch?'允许':'关闭')}${row('入场手续费','0 金币')}${room.changed?note((room.previous!==room.risk?'最高可能损失从 '+fmt(room.previous)+' 变为 '+fmt(room.risk)+' 金币。':'房间成员已更新。')+'原准备已失效，请重新确认。','circle-alert'):''}
<p>${room.coin?'开局冻结本局额度，结算后释放余款。风险按固定档向下取整，同桌可能据此推测余额区间。':'免费桌不冻结、不结算金币。'}全员准备后自动开始。</p>
${room.ready?buttons(btn('取消准备','unready'),btn('模拟全员准备','start','primary')):btn(room.changed?'重新确认准备':'确认准备','ready','primary wide','check')}${buttons(btn('模拟条件变化','change','bare'),btn('游戏规则','roomRules','bare'))}</div></div></section>`}
function demo(){modal('体验场景',`<p>仅在本地切换虚构样本。刷新恢复初始数据，声音偏好会保留。</p><div class="samples">${[['模拟 Discord 邀请','inviteDemo'],['原成员 · 满员','fullDemo'],['原成员 · 已关闭','closedDemo'],['模拟邀请过期','expiredDemo'],['未获准访问','unknownDemo'],['余额 99','poor'],['余额 101','edge'],['余额 199','sameTier'],['余额 600','mid'],[cooldown?'结束冷却':'模拟金币冷却','cool'],['长昵称','long'],['重新登录','logout'],['双胡与碰','conflict'],['结算样例','examples']].map(([t,a])=>btn(t,a)).join('')}</div><h3>直接试桌 · 免费演示</h3><div class="samples">${names.map((n,i)=>btn(n,'trial:'+i,'soft')).join('')}</div>`)}
function examples(){return title('结算样例')+settlementExamples()}
function table(publicState){
 root.innerHTML=`<div id="gameShell"><div class="gameTop">${ib('arrow-left','离开试桌','leave')}<b>${names[game]}</b><span class="mode">${readOnly?(eliminated?'淘汰 · 只读':'观战 · 只读'):(room.coin?'金币局':'免费休闲')}<span> · 试桌</span></span><div class="group">${!readOnly&&room.watch?ib('eye','切换公开观战视角','spectate'):''}${ib('wifi-off','模拟断线','disconnect')}${ib(audioKit.muted?'volume-x':'volume-2','切换静音','mute')}</div></div><section id="surface"></section></div>`;
 const host=document.querySelector('#surface');
 const api={publicState,conflict:room.conflict,relaxed:room.time?.startsWith('宽松'),nickname:esc(profile.name),readOnly,eliminated,coin:room.coin,risk:readOnly?0:room.risk,sound:k=>{if(!disconnected&&host.isConnected)sound(k)},toast,avatar:av,isPaused:()=>disconnected||dlg.open||!host.isConnected,finish:(...args)=>{if(host.isConnected&&(!readOnly||eliminated)){if(disconnected)pending=args;else finish(...args)}},eliminate:state=>{if(host.isConnected){eliminated=readOnly=true;table(state)} }};
 sessionView=api;
 (game<3?cardsTable:boardsTable)(game,host,api)
}
function finish(outcome,multiplier=1,reason='试桌结束'){
 if(page!=='table'||room.settled)return;room.settled=true;recent=game;
 const r=room.risk;
 const receipt=room.coin?settlementSample(game,outcome,multiplier,reason,r):{delta:0,theory:0,limited:false};
 const gain=receipt.delta;
 last={game,coin:room.coin,...receipt,outcome,multiplier,reason,risk:r,ranked:room.coin&&room.type!=='私人房间'};
 profile.history.unshift(last);if(room.coin){profile.balance+=gain;profile.ledger.unshift({label:names[game]+'结算',delta:gain,balance:profile.balance})}
 go('result');
 // 先让公开裁决播完，再播胜负与本人实收，离开时不追播。
 // 结果与到账分开。离开结果页、隐藏标签或静音后均不追播。
 const receiptPage=root.querySelector('.panel.result');
 if(!audioKit.muted)setTimeout(()=>{
  if(receiptPage?.isConnected&&!document.hidden&&!audioKit.muted)sound(outcome==='loss'?'lose':outcome)
 },500);
 if(gain&&!audioKit.muted)setTimeout(()=>{
  if(receiptPage?.isConnected&&!document.hidden&&!audioKit.muted)sound('coins')
 },1550)
}
function result(){const {delta,coin,outcome,reason,risk,multiplier,theory,edges,explanation}=last;
 return `<div class="panel result">${cover(game)}<small>${names[game]} · ${coin?'金币局':'免费休闲'}</small><h1 tabindex="-1">${game===0&&outcome==='draw'?'并列第一':({win:'本局胜利',loss:'本局失利',draw:'平局'})[outcome]}</h1><p>${esc(reason)}</p><h2 class="delta ${delta<0?'negative':''}">${coin?'本人实际到账　':''}${delta>0?'+':''}${fmt(delta)} 金币</h2>
 ${coin?row('本人理论净额',(theory>0?'+':'')+fmt(theory)+' 金币'):''}
 ${row(game===2?'分边倍率':'局内依据',edges?esc(edges):game===2?'见上方双边倍率':'固定回合演示')}${row('本局风险上限',fmt(risk)+' 金币')}${row('我的可用余额',fmt(profile.balance)+' 金币')}${row('竞争榜',last.ranked?'公开金币局 · 待核验':'仅记战绩，不进竞争榜')}
 <p>${coin?esc(explanation):'免费局不冻结、不收取金币。'}</p>
 ${buttons(btn('返回大厅','lobby'),btn('再来一局','again','primary','rotate-ccw'))}</div>`}
function claim(kind){const s=kind==='sign',flag=s?'signed':'relief';
 if(profile[flag]||(!s&&profile.balance>=100))return toast('当前不可重复领取');
 const delta=s?200:300-profile.balance;profile[flag]=true;profile.balance+=delta;
 profile.ledger.unshift({label:s?'每日签到':'破产救济',delta,balance:profile.balance});
 closeModal();render();sound('coins');toast((s?'已签到':'已领取救济')+' · +'+delta+' 金币')
}
function go(to){
 clearTimeout(toastTimer);document.querySelector('#toast').classList.remove('show');
 if(!logged)to='login';if(to==='lobby'&&location.hash)history.replaceState(null,'',location.href.split('#')[0]);if(to!=='queue'){clearInterval(queue);queue=null}
 closeModal();page=to;window.scrollTo(0,0);render();root.querySelector('h1')?.focus({preventScroll:true})
}
function render(){document.body.classList.toggle('reduce',reduce);document.body.classList.toggle('playing',page==='table');
 document.title=(page==='table'?names[game]:({examples:'结算样例',lobby:'游戏大厅',login:'模拟登录',rooms:'公开房间',room:'等待准备',queue:'快速匹配',result:'本局结算',wallet:'金币流水',profile:'个人资料',history:'我的战绩',ranking:'排行榜',settings:'设置',rules:'游戏规则'})[page])+' · Odysseia Games';
 if(page==='table')return table();
 const view={examples,login,lobby,rooms,room:readyRoom,queue:queueView,result}[page];
 const full=['room','queue','login','result'].includes(page);
 root.innerHTML=(full?'':header())+`<main class="wrap ${page}">${view?view():''}</main>`+(full?'<div class="prototypeLabel">交互原型 · 模拟数据</div>':foot());
 if(!view)accountPage(page,root.querySelector('main'),{game,names,go,profile,icon,avatar:av,cover,toast,modal,claim,escape:esc,refresh:render,logout,motion:v=>{reduce=v;document.body.classList.toggle('reduce',v)},reduce})
}
function logout(){if(location.hash)history.replaceState(null,'',location.href.split('#')[0]);logged=false;loginError='';go('login')}
// 原成员资格是独立的本地演示夹具，不能从链接构造。房态只在授权后取用。
const priorSeat=Symbol('原成员'),returnSeat=Symbol('本页回跳');
const refusal='邀请不可用或无权加入';
let proof=null,sessionView=null,outage=false,roleExpired=false;
function requireAccess(){
 if(!roleExpired)return true;
 modal('需要重新验证',note('社区准入身份组已失效。原席可以完成本局，开新局前请重新验证。')+buttons(btn('返回','close'),btn('重新登录','logout','primary')));
 return false
}
function openInvite(value,credential=null){
 proof=credential;invite=value||'INVALID';logout()
}
function returnFromLogin(){
 logged=true;roleExpired=false;loginError='';
 const v=invite,member=proof===priorSeat;
 invite='';proof=null;go('lobby');
 if(!v)return;
 if(v===returnSeat&&room){
  const {coin,type,watch,code,time,cap}=room;
  if(code==='SAIL26'&&savedRoom?.pass){join();dlg.querySelector('[name=code]').value=code;dlg.querySelector('[name=pass]').focus();return}
  return enter(coin,{type,watch,code,time,cap})
 }
 if(savedRoom&&v===savedRoom.token&&!savedRoom.pass){
  game=savedRoom.game;
  return enter(savedRoom.coin,{type:'私人房间',code:'SAIL26',watch:savedRoom.watch,time:savedRoom.time})
 }
 if(v==='HARBOR'){game=0;return enter(false,{type:'私人房间',code:v,watch:false})}
 if(member&&v==='FULL'){
  game=0;return modal('已核验原成员身份','<p>房间已满。可查看同玩法公开桌，或按已授予的权限观战。</p>'+buttons(btn('查看公开桌','rooms'),btn('获准观战','watch','primary')))
 }
 if(member&&v==='CLOSED')return modal('房间已关闭','<p>已核验原成员身份。请联系房主重新开桌。</p>'+btn('返回大厅','close','primary'));
 modal(refusal,note('请联系邀请人确认访问资格并索取新链接。','lock')+btn('返回大厅','close','primary'))
}
function rules(){modal(names[game]+' · 试桌规则',`<p>${['秘密选择货签，声明普通货或急件。有人验货时才翻牌，错误方失去耐心。','管理热度，用转管、隔热片等应对危机，尽量留到最后。','叫抢地主、加倍，再按牌型出牌。先出完手牌的一方获胜。','红方先行。将帅不能照面，注意棋钟。认输前需要确认。','可吃上家弃牌。有人胡牌后结束，支持多家胡牌。','换三张后定缺，不能吃牌。胡牌后其他人继续血战。'][game]}</p><p>规则与计时为片段演示，实际开局以确认版本为准。</p>${btn('知道了','close','primary')}`)}
function pick(i){game=i;sound('select');render();const pick=root.querySelector('.chosen .pick');pick.focus({preventScroll:true});if(innerWidth<=820)pick.scrollIntoView({block:'nearest'})}
const acts={
 lobby:()=>go('lobby'),rooms:()=>{filter='全部';go('rooms')},profile:()=>go('profile'),wallet:()=>go('wallet'),history:()=>go('history'),settings:()=>go('settings'),ranking:()=>go('ranking'),rules:()=>go('rules'),roomRules:rules,logout,auth:returnFromLogin,
 deny:()=>{loginError='未通过社区身份组验证。请核对 Discord 账号与服务器身份组后重试。';render();sound('error')},
 cancelInvite:()=>{invite='';proof=null;loginError='';render()},inviteDemo:()=>openInvite('HARBOR'),fullDemo:()=>openInvite('FULL',priorSeat),closedDemo:()=>openInvite('CLOSED',priorSeat),expiredDemo:()=>openInvite('EXPIRED'),unknownDemo:()=>openInvite('OTHER'),
 sign:()=>claim('sign'),demo,close:closeModal,create:()=>create(),join,newfree:()=>create(true),match:chooseMode,resume:()=>{game=recent;render();root.querySelector('.recent').focus({preventScroll:true});chooseMode()},free:()=>{filter='免费休闲';go('rooms')},empty:()=>{empty=!empty;render()},
 gold:()=>{if(blocked())return;assigned=false;go('queue');const start=Date.now();queue=setInterval(()=>{let e=document.querySelector('#elapsed');if(e)e.textContent='已等待 '+Math.floor((Date.now()-start)/1000)+' 秒'},500)},
 cancelQueue:()=>{if(assigned||page!=='queue')return;go('lobby');sound('cancel');toast('已取消，保留原游戏选择')},
 assigned:()=>{if(page!=='queue')return;assigned=true;enter(true,{type:'快速匹配'});sound('match')},
 race:()=>{acts.assigned();modal('已分桌',note('分桌先于取消完成。尚未准备，可以退出，不会冻结金币。')+buttons(btn('退出房间','lobby'),btn('查看房间','close','primary')))},
 leave:()=>modal('退出试桌？','<p>结束当前本地演示，未结算样本不记入战绩。</p>'+buttons(btn('继续','close'),btn('确认退出','lobby','primary'))),
 ready:()=>{if(room.coin&&profile.balance<100)return low();room.ready=true;room.accepted=room.version;room.changed=false;render();sound('ready');toast('已准备，等待最后一位玩家')},
 unready:()=>{room.ready=false;render()},change:()=>{room.previous=room.risk;room.version++;room.ready=false;room.changed=true;room.cap=room.cap===1600?100:1600;room.risk=offer();render();sound('error');toast('条件发生变化，请重新准备')},
 start:()=>{if(page!=='room'||!room.ready||room.accepted!==room.version)return;readOnly=eliminated=disconnected=false;go('table');sound('start')},
 again:()=>{const {type,coin,code,time,watch,cap,conflict}=room;enter(coin,{type,code,time,watch,cap,conflict})},
 showcode:()=>modal('房间码','<h2>'+room.code+'</h2><p>仅限本地模拟，不可用于真实房间。</p>'),
 invite:()=>modal('邀请好友','<p>复制的邀请仅在本页有效。回跳将模拟登录，不会向 Discord 发送消息。</p>'+buttons(savedRoom?.pass&&room.code==='SAIL26'?'<small>密码房仅限原页回跳</small>':btn('复制链接','copy'),btn('模拟邀请回跳','rejoin','primary'))),
 copy:async()=>{const code=room.code==='SAIL26'?savedRoom.token:'HARBOR';
 const url=location.href.split('#')[0]+'#invite='+code;try{await navigator.clipboard.writeText(url);toast('已复制本地演示入口')}catch{modal('手动复制','<input aria-label="邀请链接" readonly value="'+esc(url)+'">')}},
 rejoin:()=>{openInvite(returnSeat)},
 watch:()=>{game=0;room={watch:true,coin:false,risk:0};readOnly=true;eliminated=false;go('table')},
 spectate:()=>{if(!room.watch)return;modal('查看公开视角','<p>当前片段将结束，切换为只读观战。不会显示手牌和报价。</p>'+buttons(btn('取消','close'),btn('确认观战','observe','primary')))},
 observe:()=>{readOnly=true;go('table')},
 disconnect:()=>{disconnected=true;root.inert=true;root.style.visibility="hidden";modal('连接已断开',note('保留当前席位，恢复不会重置原时限。','wifi-off')+buttons(btn('模拟恢复失败','lost'),btn('换端恢复','transfer'),btn('重新连接','reconnect','primary'))+buttons(btn('平台故障','platform','bare'),btn('身份组失效','roleLost','bare'),btn('认证失效','revoke','bare')));sound('disconnect')},
 platform:()=>{
  outage=true;sessionView?.fault?.(true);
  modal('平台故障 · 计时暂停',note('已保留剩余时间和已锁定的操作，故障期间不计时。')+buttons(btn('模拟平台恢复','reconnect','primary')))
 },
 roleLost:()=>{roleExpired=true;acts.reconnect();toast('身份组已失效 · 本局结束后需重新验证')},
 revoke:()=>{
  root.inert=false;root.style.visibility='';disconnected=false;pending=null;sessionView=null;room=null;savedRoom=null;
  logout();loginError='认证已失效，已停止接收牌局信息。请重新登录。';render()
 },
 lost:()=>modal('暂时无法恢复','<p>仍在核对席位，此时不能提交动作。</p>'+buttons(btn('退出演示','exit'),btn('重试','reconnect','primary'))),
 exit:()=>{root.inert=false;root.style.visibility='';disconnected=false;go('lobby')},transfer:()=>acts.reconnect(true),reconnect:(transfer=false)=>{if(!disconnected)return;disconnected=false;root.inert=false;root.style.visibility='';closeModal();if(outage){outage=false;sessionView?.fault?.(false)}if(transfer)sessionView?.redraw?.();sound('reconnect');if(pending){const args=pending;pending=null;return finish(...args)}toast(readOnly?'已恢复只读视角':transfer?'已换端 · 沿用原席位和截止时间':'已恢复原席位')},
 mute:()=>{let mute=audioKit.mute();document.querySelector('[data-a=mute]').innerHTML=icon(mute?'volume-x':'volume-2');toast(mute?'已静音':'已恢复声音')},
 cool:()=>{cooldown=!cooldown;closeModal();toast(cooldown?"新金币房冷却中 · 演示":"冷却已结束")},poor:()=>sampleBalance(99),edge:()=>sampleBalance(101),sameTier:()=>sampleBalance(199),mid:()=>sampleBalance(600),long:()=>{profile.name=profile.name==='阿沐'?'海风吹过第十七座灯塔的白色信天翁_2026':'阿沐';closeModal();render()},
 pick:i=>pick(+i),examples:()=>go('examples'),conflict:()=>{if(!requireAccess())return;game=4;enter(false,{conflict:true});room.ready=true;room.accepted=1;acts.start()},list:i=>{game=+i;acts.rooms()},filter:f=>{filter=f;render();root.querySelector('.filter [aria-pressed=true]').focus()},enter:i=>enter(+i%2===0),trial:i=>{if(!requireAccess())return;game=+i;enter(false);room.ready=true;room.accepted=1;acts.start()}
};
function sampleBalance(n){profile.ledger.unshift({label:'切换演示余额',delta:n-profile.balance,balance:n});profile.balance=n;closeModal();render();toast('已切换余额样本')}
document.addEventListener('click',e=>{const b=e.target.closest('[data-a]');if(!b||b.disabled||b.closest('[data-audio-panel]'))return;
 const [a,v]=b.dataset.a.split(':');if(!Object.hasOwn(acts,a))return;
 if(disconnected&&!['lost','reconnect','transfer','exit','platform','revoke','roleLost'].includes(a))return;
 if(['create','newfree','join','enter','gold','again','watch','inviteDemo'].includes(a)&&!requireAccess())return;
 if(!['mute','sign','disconnect','reconnect','transfer','start','pick','ready','assigned','race'].includes(a))sound(a==='close'?'cancel':a==='lobby'?'back':'click');acts[a](v)});
document.addEventListener('change',e=>{if(e.target.id==='roomGame'){game=+e.target.value;render();document.querySelector('#roomGame').focus()}if(e.target.id==='kind')document.querySelector('#privateOptions').hidden=e.target.value==='public'});
dlg.addEventListener('cancel',e=>{e.preventDefault();if(!disconnected)closeModal()});
dlg.addEventListener('submit',e=>{e.preventDefault();const form=e.target,d=new FormData(form);
 if(form.id==='newRoom'){const priv=d.get('type')==='private';if(d.get('mode')==='coin'&&blocked())return;game=+d.get('game');if(priv)savedRoom={game,token:crypto.randomUUID(),pass:d.get('pass'),coin:d.get('mode')==='coin',time:d.get('time'),watch:d.has('watch')};
 enter(d.get('mode')==='coin',priv?{type:'私人房间',code:'SAIL26',watch:d.has('watch'),time:d.get('time')}:{})}
 if(form.id==='codeForm'){const code=String(d.get('code')).trim().toUpperCase();
 if(code==='HARBOR'){game=0;enter(false,{type:'私人房间',code,watch:false})}
 else if(code==='SAIL26'&&savedRoom&&savedRoom.pass===d.get('pass')){
  game=savedRoom.game;enter(savedRoom.coin,{code,type:'私人房间',watch:savedRoom.watch,time:savedRoom.time})
 }else{
  const error=form.querySelector('.error');
  error.id='joinError';error.textContent=refusal;
  form.setAttribute('aria-describedby',error.id);
  form.oninput=()=>{form.removeAttribute('aria-describedby');error.textContent=''};
  form.elements.namedItem('code').focus();sound('error')
 }
 }});
let savedRoom=null;
function route(){const h=location.hash.slice(1);if(disconnected)return;if(h==='invite=RETURN')return openInvite('OTHER');if(h.startsWith('invite=')){openInvite(h.slice(7));return}if(h==='login')logout();else if(logged&&h==='conflict')acts.conflict();else if(logged&&/^trial=[0-5]$/.test(h))acts.trial(h.at(-1));else if(logged&&['examples','settings','rooms','rules'].includes(h))go(h);else if(!h)go('lobby');else render()}
route();window.addEventListener('hashchange',route);

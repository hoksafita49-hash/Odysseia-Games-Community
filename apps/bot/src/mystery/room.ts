import {flavor,gameRules} from "./flavor.js";
import {chargeCooldown,cooldownUntil,gameOpen,type AccessArea} from "./access.js";
import {type effects,validNick} from "./effects.js";
import {startMatch,stepMatch,type Match} from "./match.js";
import type {messages} from "./messages.js";
import {recordMatch} from "./records.js";
import type {Room,Store} from "./store.js";

export function rooms(store:Store,fx:ReturnType<typeof effects>,cards:ReturnType<typeof messages>,eligible:(user:string,area:AccessArea,type:number)=>Promise<boolean>){
 const {state,access,flush,policy}=store;
 const occupied=(user:string)=>Object.values(state.rooms).some(r=>!r.result&&!r.match?.done&&r.players.includes(user));
 async function show(channel:string,r:Room,reply="已处理。"){
 r.revision++;
 r.dirty=true;
 flush();
 await cards.publish(channel,r);
 return reply;
 }
 async function finish(channel:string,r:Room,text:string){
 if(!r.match){await cards.discard(channel,r);return text}
 r.result=text;
 return show(channel,r,text);
 }
 async function begin(channel:string,area:AccessArea,r:Room,now:number){
 const host=r.players[0];
 if(!host||!gameOpen(access,area,r.game)||cooldownUntil(access,host,r.game,now))
 return finish(channel,r,"本区已关闭或发起人正在冷却，未开局。");
 const ok=await Promise.all(r.players.map(p=>eligible(p,area,r.channelType)));
 if(!ok[0])return finish(channel,r,"无法核实发起人资格，未开局。");
 r.players=r.players.filter((_,i)=>ok[i]);
 if(r.players.length<(r.game==="pressure"?3:2))return finish(channel,r,"符合条件的成员不足，未开局。");
 const redeemers=Object.fromEntries(r.players.map(p=>[p,state.locks[p]?.clown?state.locks[p]?.until:0]));
 const match=startMatch(r.game,r.players,now,redeemers);

 r.match=match;r.opening=true;r.until=match.deadline;
 try{await show(channel,r,"游戏开始。");}catch{
 await cards.discard(channel,r);return "开局消息未获确认，招募已释放，未扣冷却。";
 }
 chargeCooldown(access,area,host,r.game,now);policy();
 return "游戏开始。";
 }
 async function recruit(id:string,user:string,area:AccessArea,game:Match["game"],now:number,channelType:number,target?:string){
 const channel=area.channelId;
 if(state.rooms[channel])return "这里已有一场多人小游戏。";
 if(occupied(user))return "你已经参加一场多人小游戏。";
 if(target&&(target===user||!await eligible(target,area,channelType)))return "请选择本区符合资格的其他玩家。";
 const r:Room={id,channelType,...(area.parentId?{parentId:area.parentId}:{}),game,players:[user],until:now+(game==="pressure"?180000:game==="devil"?120000:60000),messages:[],revision:0,info:"",...(target?{target}:{})};
 state.rooms[channel]=r;
 return show(channel,r,"招募已发出，正式开局才计算冷却。");
 }
 async function choose(channel:string,r:Room,now:number,nick?:string,auto=false){
 const m=r.match;
 if(!m?.loser||!m.done||r.result)return "本局没有待执行的选择。";
 const seconds=m.game==="duel"?(nick?300:180):m.surrendered&&!auto?(nick?420:180):(nick?600:300);
 // 超时与按钮走同一个选择，避免重复执行。
 r.result="执行回执未确认，保留胜负，不重复执行。";r.dirty=true;flush();
 const text=await fx.apply(r,m.loser,nick?"rename":"mute",seconds,now,nick,auto);
 return finish(channel,r,text);
 }
 async function move(channel:string,r:Room,user:string,action:string,now:number){
 const m=r.match;
 if(!m)return "未开局。";
 const next=stepMatch(m,user,action,now);
 if(!next.ok)return "现在无法执行该操作。";
 const n=next.state;
 r.match=n;
 if(n===m||(!n.done&&next.private&&n.text===m.text&&n.deadline===m.deadline&&JSON.stringify(m.buttons)===JSON.stringify(n.buttons)))return next.private??"已记录。";
 r.until=n.deadline;
 r.info="";
 if(n.done){
 recordMatch(state.book,r.id,n,now);
 if(n.winner&&n.loser)r.until=now+(n.game==="duel"?30000:60000);
 else r.result="本局结束。";
 }
 if(n.effects?.length){
 r.dirty=true;
 r.info="惩罚回执待核。";
 flush();
 const info=[];
 for(const e of n.effects)info.push(await fx.apply(r,e.user,e.kind,e.seconds,now));
 r.info=info.join("\n");
 }
 if(n.done&&n.pressure){
 for(const p of Object.keys(n.pressure.redeemers)){
 const lock=state.locks[p];if(!lock?.clown)continue;
 lock.until=now;
 await fx.refresh(p,now);
 }
 }
 return show(channel,r,next.private);
 }
 async function timeout(channel:string,r:Room,area:AccessArea,now:number){
 if(r.dirty){await cards.publish(channel,r);return}
 if(r.result||r.until>now)return;
 if(r.match?.done)return r.renaming?finish(channel,r,"改名超时，不再自动禁言。"):choose(channel,r,now,undefined,true);
 if(r.match)return move(channel,r,"","timeout",now);
 if(r.game==="pressure"&&r.players.length>=3)return begin(channel,area,r,now);
 return finish(channel,r,flavor(r,"expired"));
 }
 async function click(user:string,area:AccessArea,r:Room,action:string,now:number,nick?:string){
 const channel=area.channelId;
 if(r.dirty||r.result||r.until<=now)return "本轮已结束或正在同步。";
 if(action==="gameinfo")return gameRules(r);
 if(r.match?.done){
 if(r.match.winner!==user)return "仅本局胜者可以选择。";
 if(action==="rename"&&validNick(nick))return choose(channel,r,now,nick);
 if(!r.renaming&&action==="silence")return choose(channel,r,now);
 return "请通过结算面板输入有效昵称。";
 }
 if(r.match)return move(channel,r,user,action,now);
 const host=r.players[0];
 if((action==="cancel"&&host===user)||(action==="decline"&&r.target===user))return finish(channel,r,flavor(r,"decline")+" 未计算冷却。");
 if(action==="leave"&&r.game==="pressure"&&host!==user&&r.players.includes(user)){
 r.players=r.players.filter(u=>u!==user);
 return show(channel,r,"已退出招募。");
 }
 if(!gameOpen(access,area,r.game))return "此处已关闭，不能开始新局。";

 if(action!=="join"||occupied(user)||(r.target&&r.target!==user)||r.players.length>=6)return "无法加入，请核对邀请对象和当前参与状态。";
 r.players.push(user);
 if(r.game!=="pressure"||r.players.length===6)return begin(channel,area,r,now);
 return show(channel,r,"已加入招募。");
 }
 return {click,timeout,recruit,occupied};
}

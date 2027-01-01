import {randomInt} from "node:crypto";
import {applyGameEffect,record,type Rest} from "../discord-rest.js";
import {recordPenalty} from "./records.js";
import type {State,Room} from "./store.js";

export function validNick(value?:string):value is string{
 return !!value&&value===value.trim()&&[...value].length<=32&&!/[\p{Cc}\p{Cf}<>@]/u.test(value);
}

export function effects(state:State,rest:Rest,flush:()=>void){
 const guild=state.guild;
 async function member(user:string){
 const row=await rest("GET","/guilds/"+guild+"/members/"+user);
 if(!record(row)||!record(row.user)||row.user.id!==user||row.user.bot||row.pending)throw Error("无法确认成员");
 return row;
 }
 async function change(user:string,value:Date|string|null){
 const result=await applyGameEffect(rest,guild,user,value);
 if(!record(result)||!record(result.user)||result.user.id!==user)return false;
 return value instanceof Date?typeof result.communication_disabled_until==="string"&&Math.abs(Date.parse(result.communication_disabled_until)-value.getTime())<1000:(result.nick??null)===value;
 }
 async function checkMute(user:string,now:number){
 const m=state.mutes[user];if(!m)return;
 let active:boolean;
 try{
 const raw=(await member(user)).communication_disabled_until;
 active=typeof raw==="string"&&Math.abs(Date.parse(raw)-m.until)<1000;
 }catch{m.check=now+30000;return}
 // 若外部管理操作提前结束或覆盖，只累计至最后一次确认本游戏禁言仍在的时刻。
 if(active||now>=m.until){
 const end=Math.min(now,m.until);
 if(end>m.through){
 recordPenalty(state.book,m.id,m.game,user,"mute",(end-m.through)/1000,m.actor,{auto:m.auto,segment:++m.segment});
 m.through=end;
 }
 }
 if(!active||now>=m.until)delete state.mutes[user];
 else m.check=Math.min(now+30000,m.until);
 }
 async function randomName(user:string){
 if(state.locks[user])return undefined;
 const m=await member(user);
 const pool=state.names.filter(n=>n!==m.nick);
 const nick=pool.length?pool[randomInt(pool.length)]:undefined;
 if(nick&&await change(user,nick))return nick;
 return undefined;
 }
 async function mute(user:string,seconds:number,now:number){
 if(state.mutes[user])await checkMute(user,now);
 const old=(await member(user)).communication_disabled_until;
 if(typeof old==="string"&&Date.parse(old)>now)return false;
 return change(user,new Date(now+seconds*1000));
 }
 async function rename(user:string,value:string,seconds:number,clown:boolean,now:number){
 const prior=state.locks[user];
 if(prior&&(!seconds||(!clown&&prior.clown)))return false;
 const m=await member(user);
 const original=typeof m.nick==="string"?m.nick:null;
 const base=prior?prior.original:original;
 const label=base??(record(m.user)&&typeof m.user.username==="string"?m.user.username:"玩家");
 const nick=clown?"🤡 "+[...label].slice(0,28).join(""):value;
 if(!seconds)return original!==nick&&change(user,nick);
 // 先记还原目标。即使进程在 Discord 回执前停止，也能在到期后收尾。
 state.locks[user]={original:prior?prior.original:original,nick,until:now+seconds*1000,retry:now+Math.min(seconds,60)*1000,clown};
 flush();
 if(original===nick||await change(user,nick).catch(()=>false))return true;
 if(prior)state.locks[user]=prior;else delete state.locks[user];
 flush();return false;
 }
 async function refresh(user:string,now:number){
 const lock=state.locks[user];if(!lock)return;
 const expired=lock.until<=now;
 const wanted=expired?lock.original:lock.nick;
 try{
 const current=(await member(user)).nick??null;
 if(current!==wanted&&(!expired||current===lock.nick)&&!(await change(user,wanted)))throw Error();
 if(expired)delete state.locks[user];else lock.retry=Math.min(lock.until,now+60000);
 }catch{lock.retry=now+60000;}
 }
 async function apply(room:Room,user:string,kind:"mute"|"rename"|"clown",seconds:number,now:number,nick="",auto=false){
 const ok=await (kind==="mute"?mute(user,seconds,now):rename(user,nick,seconds,kind==="clown",now)).catch(()=>false);
 if(!ok)return "🛡️ 神秘力量挡下了惩罚，未确认生效。";
 const id=[room.id,room.revision,user,kind].join(":");
 const actor=room.game==="pressure"?undefined:room.match?.winner;
 if(kind==="mute"){
 const until=now+seconds*1000;
 state.mutes[user]={id,game:room.game,auto,segment:0,through:now,until,check:Math.min(now+30000,until),...(actor?{actor}:{})};
 recordPenalty(state.book,id,room.game,user,"mute",0,actor,{auto,segment:0});
 }else if(kind!=="clown"||room.match?.done)recordPenalty(state.book,id,room.game,user,"rename",seconds,actor);
 flush();
 return "<@"+user+"> "+(kind==="mute"?"禁言":kind==="clown"?"🤡 昵称锁定":"临时改名")+" "+seconds+" 秒。";
 }
 return {rename,mute,apply,refresh,checkMute,randomName};
}

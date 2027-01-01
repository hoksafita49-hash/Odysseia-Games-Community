<script setup lang="ts">
import { computed, inject } from "vue";
import { useFenghuoSeconds } from "./fenghuo/room-clock.js";
import { faces } from "./fog-harbor/projection.js";
import { fenghuoTableKey, partyTableKey, tables } from "./free-room.js";
import GameTable from "./GameTable.js";
import PokerCard from "./PokerCard.vue";
import { d1Actions, rank, tileName } from "./table-views.js";
import { type WatchPacket, watchTable } from "./watch-table.js";

defineOptions({ inheritAttrs: false });
const props = defineProps<{ packet: WatchPacket; epoch: number; version: number }>();
const PartyTable = inject(partyTableKey, null);
const FenghuoTable = inject(fenghuoTableKey, null);
const desk = computed(() => {
  const value = watchTable(props.packet, props.epoch, props.version);
  if (value?.kind === "fenghuo" && !FenghuoTable) return null;
  return value?.kind === "party" && !PartyTable ? null : value;
});
const remaining = FenghuoTable
  ? useFenghuoSeconds(() => (desk.value?.kind === "fenghuo" ? desk.value.frame.clock : null))
  : null;
function seat(n: number | null) {
  return n === null ? "" : `${n + 1} 号位`;
}

const status = computed(() => {
  const f = desk.value?.frame;
  if (!f) return "";
  if (props.packet.phase === "finished") {
    if (f.game === "fuse") {
      const winner = f.view.players.find((p) => p.out === null);
      return winner ? `${seat(winner.seat)}获胜` : "本局无胜者";
    }
    if (f.game === "fog") {
      const winner = f.view.result?.winner;
      return winner == null ? "本局无胜者" : `${seat(winner)}获胜`;
    }
    return "本局已结束";
  }
  switch (f.game) {
    case "fh5":
    case "fh8": {
      const stages = {
        lord: "主公选将",
        choose: "等待选将",
        play: "出牌",
        respond: "响应",
        counter: "等待响应",
        rescue: "救援",
        discard: "弃牌",
        skill: "发动技能",
        end: "本局已结束",
      };
      return seat(f.view.actor) + stages[f.view.stage];
    }
    case "x1":
      if (f.view.ruling?.type === "review") return "待裁决 · 停钟";
      return (f.view.turn === "red" ? "红方" : "黑方") + (f.view.check ? "应将" : "行棋");
    case "d1":
      if (f.view.phase === "review") return "待裁决 · 停钟";
      if (f.view.phase === "double") return "加倍阶段";
      return (
        seat(f.view.actor) +
        (f.view.phase === "call" ? "叫地主" : f.view.phase === "rob" ? "抢地主" : "出牌")
      );
    case "m1":
    case "m2":
      if (f.view.stage === "exchange") return "换三张";
      if (f.view.stage === "declare") return "定缺";
      if (f.view.stage === "response") return "等待响应";
      return `${seat(f.view.actor)}出牌`;
    case "fuse":
      return (
        seat(f.view.actor) +
        (f.view.stage === "defuse" ? "拆除炸弹" : f.view.stage === "reinsert" ? "放回炸弹" : "行动")
      );
    case "fog":
      return seat(f.view.game.actor) + (f.view.game.phase === "cut" ? "剪线" : "行动");
  }
});

// 画面使用原桌的空席分支。独立的读屏文字不含座位资料按钮和行棋交点按钮。
const description = computed(() => {
  const f = desk.value?.frame;
  if (!f) return "";
  const parts: string[] = [];
  if (f.clock?.deadline != null)
    parts.push(`同步时剩余 ${Math.max(0, Math.ceil((f.clock.deadline - f.clock.now) / 1000))} 秒`);
  if (f.game === "x1") {
    const v = f.view;
    const last = v.line.at(-1);
    if (last) parts.push(`上一步 ${last.from} 到 ${last.to}`);
    if (v.result)
      parts.push(v.result.winner === null ? "对局结束" : `${seat(v.result.winner)}获胜`);
    const names = {
      red: { K: "帅", A: "仕", E: "相", H: "马", R: "车", C: "炮", P: "兵" },
      black: { K: "将", A: "士", E: "象", H: "马", R: "车", C: "炮", P: "卒" },
    };
    v.board.forEach((p, n) => {
      if (!p) return;
      const label = String.fromCharCode(97 + (n % 9)) + Math.floor(n / 9);
      parts.push(label + (p.color === "red" ? " 红" : " 黑") + names[p.color][p.kind]);
    });
  } else if (f.game === "fog") {
    const { players, target, last, reveal } = f.view.game;
    parts.push(`主题牌 ${faces[target]}`);
    if (last) parts.push(`${seat(last.seat)}声明 ${last.count} 张${faces[target]}`);
    if (reveal) parts.push(`翻牌 ${reveal.cards.map((card) => faces[card]).join("、")}`);
    for (const p of players)
      parts.push(
        seat(p.seat) + (p.active ? `${p.count} 张，余 ${p.remainingFuses} 根引线` : "出局"),
      );
  } else if (f.game === "fuse") {
    parts.push(`余牌 ${f.view.remaining} 张，炸弹 ${f.view.bombs} 张`);
    for (const p of f.view.players) parts.push(seat(p.seat) + (p.out ? "出局" : `${p.count} 张`));
  } else if (f.game === "fh5" || f.game === "fh8") {
    parts.push(`主公 ${seat(f.view.lord)}，余牌 ${f.view.remaining} 张`);
    for (const p of f.view.players)
      parts.push(seat(p.seat) + (p.dead ? "阵亡" : `体力 ${p.hp}，手牌 ${p.count} 张`));
    if (f.view.result) parts.push(f.view.result.reason);
  } else if (f.game === "d1" || f.game === "m1" || f.game === "m2") {
    for (const [i, n] of f.view.counts.entries()) parts.push(`${seat(i)} ${n} 张`);
    if (f.game === "d1") {
      if (f.view.bottom) parts.push(`底牌 ${f.view.bottom.map(rank).join("、")}`);
      f.view.seatActions?.forEach((action, i) => {
        if (action) parts.push(seat(i) + d1Actions[action]);
      });
      const played = f.view.table;
      if (played) parts.push(`${seat(played.seat)}打出 ${played.cards.map(rank).join("、")}`);
    } else {
      const offer = f.view.offer;
      parts.push(`余牌 ${f.view.remaining} 张`);
      if (offer)
        parts.push(
          seat(offer.source) + (offer.kind === "rob" ? "补杠" : "打出") + tileName(offer.face),
        );
    }
  }
  return parts.join("，");
});
</script>

<template>
  <section v-if="desk" class="watch-table" :data-game="desk.frame.game"
    :aria-label="`${tables[desk.frame.game].name}只读观战`">
    <div class="watch-caption">
      <span>只读观战 · {{ tables[desk.frame.game].name }}</span>
      <strong role="status">{{ status }}</strong>
    </div>
    <p class="watch-description">{{ description }}</p>
    <div class="watch-scene" inert>
      <GameTable v-if="desk.kind === 'table'" :key="epoch" :audience="desk.audience"
        :frame="desk.frame" blocked />
      <FenghuoTable v-else-if="desk.kind === 'fenghuo' && FenghuoTable" :key="epoch"
        :view="desk.frame.view" :viewer-seat="null" :seconds="remaining" busy recovered />
      <PartyTable v-else-if="desk.kind === 'party' && PartyTable" :key="epoch" :room-id="desk.roomId"
        :game-id="desk.gameId" :self="null" :frame="desk.frame" blocked />
      <div v-if="desk.frame.game === 'd1'" class="watch-poker">
        <div v-for="(count,i) in desk.frame.view.counts" :key="i">
          <div class="watch-cards">
            <PokerCard v-for="n in count" :key="n" :card="null" />
          </div>
          <span>{{ seat(i) }} · {{ count }} 张</span>
        </div>
      </div>
    </div>
  </section>
  <p v-else role="status">等待观战画面同步</p>
</template>

<style scoped>
.watch-table,
.watch-scene {
  display: flex;
  position: relative;
  flex: 1 1 0;
  flex-direction: column;
  width: 100%;
  min-height: 0;
  min-width: 0;
}
.watch-table {
  height: 100%;
  background: #0b332e;
  color: #fff9e8;
}
.watch-caption {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 4px;
  padding: 5px 3%;
  font-size: clamp(12px, 3vw, 15px);
  line-height: 1.45;
  font-variant-numeric: tabular-nums;
}
.watch-caption strong {
  color: #ffdc90;
  text-align: right;
}
.watch-description {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}
.watch-scene {
  container: watch / size;
  pointer-events: none;
}
.watch-scene :deep(.fh-table :is(.fh-motion, .fh-book, .fh-header-log, .fh-sidebar nav)),
.watch-scene :deep(.fh-table :is(.fh-commands > p, .fh-rotate button, .fh-rotate p:last-of-type)),
.watch-scene :deep(.v-tools),
.watch-scene :deep(.fh-tools),
.watch-scene :deep(.fw-header) {
  display: none;
}
.watch-scene :deep(.surface.dv-root) {
  min-height: 0;
}
.watch-poker {
  position: absolute;
  inset: auto 3% 3%;
  display: flex;
  gap: 3%;
  justify-content: center;
  color: #fff9e8;
  text-shadow: 0 1px 3px #003139, 0 0 4px #003139;
  text-align: center;
  font-size: clamp(12px, 2.5cqw, 17px);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.watch-poker > div {
  width: min(31%, 300px);
}
.watch-cards {
  display: flex;
  justify-content: center;
  height: min(13cqh, 11cqw, 108px);
  margin-bottom: 5px;
}
.watch-cards .dv-paper {
  flex: 0 0 auto;
  width: auto;
  aspect-ratio: 100 / 144;
}
.watch-cards .dv-paper + .dv-paper {
  margin-left: calc(min(1cqw, 10px) - min(13cqh, 11cqw, 108px) * 100 / 144);
}
.watch-scene :deep(.fw-stage) {
  grid-template-rows: 1fr 1.25fr 0.8fr;
  grid-template-columns: 100%;
}
.watch-scene :deep(.fw-orbit),
.watch-scene :deep(.fw-center),
.watch-scene :deep(.fw-turn) {
  grid-area: auto;
  text-align: center;
}
.watch-scene :deep(.fw-orbit .v-seat) {
  min-width: 0;
  flex-basis: 0;
}
.watch-scene :deep(.fw-orbit .v-role) {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.watch-scene :deep(.fw-orbit .v-role)::before {
  content: "";
  width: 0.65em;
  height: 0.9em;
  border: 1px solid #fff2c2;
  border-radius: 2px;
  background: #5947aa;
  box-shadow: -2px 1px #efc48e;
}
@container watch (max-height: 355px) {
  .watch-scene :deep(.fw-stage) {
    grid-template-columns: 58% 42%;
    grid-template-rows: 1fr auto;
  }
  .watch-scene :deep(.fw-center) {
    grid-area: 1 / 2 / 3 / 3;
    --pile: clamp(42px, 10cqw, 85px);
  }
  .watch-scene :deep(.fw-orbit) {
    align-self: center;
  }
  .watch-scene :deep(.fw-turn) {
    align-self: start;
    padding-bottom: 6px;
  }
}
</style>

<script setup lang="ts">
import { cardFaces, roster } from "@odysseia/fenghuo-sanguo/catalog";
import { computed, ref, watch } from "vue";
import { art, focus } from "./art.js";
import FenghuoDetails from "./FenghuoDetails.vue";
import FenghuoSheet from "./FenghuoSheet.vue";
import { goals, title } from "./guide.js";
import "./guide.css";

defineProps<{ seconds?: number | null; prompt?: string }>();
defineEmits<{ close: [] }>();
const tabs = ["武将", "卡牌", "身份与规则"] as const;
const tab = ref<(typeof tabs)[number]>("武将");
const keyword = ref("");
const filter = ref("");
const selected = ref<string>();
const gallery = ref<HTMLDivElement>();
const filters = computed(() =>
  tab.value === "武将" ? ["魏", "蜀", "吴", "群"] : ["基本牌", "锦囊牌", "装备牌"],
);
const items = computed(() => {
  const term = keyword.value.trim();
  if (tab.value === "卡牌") {
    return cardFaces
      .filter(
        (c) =>
          (!filter.value || c.category === filter.value) && (c.name + c.subtype).includes(term),
      )
      .map((c) => ({ id: c.artId, note: c.subtype }));
  }
  return roster
    .filter(
      (h) =>
        (!filter.value || h.faction === filter.value) &&
        (!term || h.name.includes(term) || h.skills.some((s) => s.name.includes(term))),
    )
    .map((h) => ({ id: h.artId, note: `${h.faction} · ${h.skills.map((s) => s.name).join(" ")}` }));
});
watch(tab, () => {
  filter.value = "";
  keyword.value = "";
});
watch([tab, keyword, filter], () => {
  if (gallery.value) gallery.value.scrollTop = 0;
});
</script>
<template>
 <FenghuoSheet class="fh-catalog" label="烽火三国图鉴" :prompt="prompt ?? ''" :seconds="seconds ?? null" :back="!!selected" @back="selected=undefined" @close="$emit('close')">
  <div v-show="!selected" class="fh-shelf">
   <nav aria-label="查阅分类">
    <button v-for="item in tabs" :key="item" type="button" :aria-pressed="tab===item" @click="tab=item">{{item}}</button>
    <template v-if="tab!=='身份与规则'">
     <div class="fh-filters">
      <button v-for="item in ['',...filters]" :key="item" type="button" :aria-pressed="filter===item" @click="filter=item">{{item||'全部'}}</button>
     </div>
     <input v-model="keyword" type="search" aria-label="检索名称" :placeholder="tab==='武将'?'武将或技能名':'牌名或类别'"/>
    </template>
   </nav>
   <div v-if="tab==='身份与规则'" class="fh-rules">
    <h3>身份局</h3>
    <p>五人局为主公、忠臣、两名反贼和内奸。八人局为主公、两名忠臣、四名反贼和内奸。主公公开，其余角色阵亡或对局结束时揭示身份。武将势力与身份无关。</p>
    <div class="fh-roles">
     <article v-for="(text,id) in goals" :key="id">
      <img class="fh-role-art" loading="lazy" :src="art(id)" alt=""/><div><h3 class="fh-role-title">{{title(id)}}</h3><p>{{text}}</p></div>
     </article>
    </div>
    <h3>行动与响应</h3>
    <p>主公先选将，其余人随后各自锁定。常规回合分为准备、判定、摸牌、出牌、弃牌和结束。依牌桌提示选牌或技能，再按顺序点选目标并确认。仅在当前时限内可提交，查看图鉴时倒计时继续。</p>
    <p>点已选的牌或角色可撤选。按住牌或武将查看详情。受到攻击时按提示响应，体力降至零或以下时依次求救。阵亡后可留观或离桌，本局结束后自动结算。免费对局不计金币或正式战绩。</p>
   </div>
   <div v-else ref="gallery" class="fh-gallery">
    <p class="fh-no-results" v-if="!items.length" role="status">没有匹配的{{tab}}，试试其他名称或分类。</p>
    <button class="fh-entry" v-for="item in items" :key="item.id" type="button" @click="selected=item.id">
     <img loading="lazy" decoding="async" :src="art(item.id)" :style="{objectPosition:focus(item.id)}" alt=""/>
     <b>{{title(item.id)}}</b><small>{{item.note}}</small>
    </button>
   </div>
  </div>
  <FenghuoDetails v-if="selected" :art-id="selected" large/>
 </FenghuoSheet>
</template>

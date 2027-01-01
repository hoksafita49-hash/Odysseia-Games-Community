<script setup lang="ts">
import { GameButton, GameDialog } from "@odysseia/ui";
import { computed, ref, watch } from "vue";
import { type FreeGame, type FreeGameId, type FreeRoomHost, freeGames } from "./free-rooms.js";

const props = defineProps<{ host: FreeRoomHost; locked: boolean; viaDiscord?: boolean }>();
const emit = defineEmits<{ tone: [] }>();
// 首发入口没有派对桌。只在同版服务端实际提供时展示其卡片和建房选项。
const catalog = computed(() =>
  freeGames.filter(({ id }) => (id !== "FOG" && id !== "FUSE") || available(id)),
);
const selected = ref<FreeGameId>();
const status = ref<"idle" | "pending" | "declined" | "unknown" | "opened">("idle");
const game = computed(() => catalog.value.find((g) => g.id === selected.value));
const waiting = computed(() => {
  const seconds = props.host.createWait;
  return seconds ? `Discord 身份核验暂时限流，请在 ${seconds} 秒后重试建房。无需重新登录。` : "";
});
const blocked = computed(
  () =>
    props.viaDiscord ||
    props.locked ||
    !!waiting.value ||
    !["idle", "declined"].includes(status.value),
);
function available(id: FreeGameId) {
  return props.host.available.includes(id);
}
function choose(item: FreeGame) {
  if (blocked.value || !available(item.id)) return;
  selected.value = item.id;
  emit("tone");
}
watch(selected, () => {
  if (status.value === "declined") status.value = "idle";
});
async function confirm() {
  const id = selected.value;
  if (!id || blocked.value || !available(id)) return;
  status.value = "pending";
  try {
    const result = await props.host.open(id);
    status.value = result === "declined" || result === "opened" ? result : "unknown";
  } catch {
    status.value = "unknown";
  }
}
</script>

<template>
  <article v-for="item in catalog" :key="item.id" class="free-entry">
    <div v-if="viaDiscord" class="art" :style="{ '--col': item.col, '--row': item.row }" aria-hidden="true"></div>
    <button v-else
      type="button" class="art" :style="{ '--col': item.col, '--row': item.row }"
      :aria-label="'选择' + item.name" aria-haspopup="dialog"
      :disabled="blocked || !available(item.id)" @click="choose(item)"
    ></button>
    <div class="caption">
      <div>
        <h2>{{ item.name }}</h2>
        <small>{{ item.seats }} 人 · {{ available(item.id) ? '免费私房' : '暂未开放' }}</small>
      </div>
      <GameButton v-if="!viaDiscord"
        :aria-label="item.name + '创建房间'" aria-haspopup="dialog"
        :disabled="blocked || !available(item.id)" @click="choose(item)"
      >创建房间</GameButton>
    </div>
  </article>
  <p v-if="!game && status === 'unknown'" role="alert" class="free-message">
    创建结果尚未确认，请先同步房间进度。
  </p>
  <p v-else-if="!game && status === 'pending'" role="status" class="free-message">正在创建房间…</p>
  <p v-else-if="!game && waiting" class="free-message">{{ waiting }}</p>
  <GameDialog v-if="game && !viaDiscord" title="创建私人房间" @close="selected = undefined">
    <fieldset class="free-picker" :disabled="blocked">
      <legend>选择玩法</legend>
      <label v-for="item in catalog" :key="item.id" :class="{ chosen: selected === item.id }">
        <input v-model="selected" type="radio" name="free-game" :value="item.id" :disabled="!available(item.id)" />
        <span>{{ item.name }}</span>
        <small>{{ available(item.id) ? item.seats + ' 人' : '未开放' }}</small>
      </label>
    </fieldset>
    <p aria-live="polite">{{ game.name }} · {{ game.seats }} 人免费私房，不涉及金币和排名。</p>
    <p v-if="status === 'unknown'" role="alert">创建结果尚未确认，请先同步房间进度。</p>
    <p v-else-if="!available(game.id)" role="alert">该玩法暂未开放，请重新选择。</p>
    <p v-else-if="waiting">{{ waiting }}</p>
    <p v-else-if="status === 'declined'" role="alert">{{ host.createError || '未能创建房间，请核对后重试。' }}</p>
    <p v-if="host.preview">本地预览，仅展示席位，不会创建联机房间。</p>
    <GameButton
      :busy="status === 'pending'" :disabled="blocked || !available(game.id)"
      @click="confirm"
    >{{ host.preview ? '预览免费房间' : '创建免费房间' }}</GameButton>
  </GameDialog>
</template>

<style scoped>
.free-entry {
  min-width: 0;
}
.free-entry .caption {
  flex-wrap: wrap;
  gap: 8px;
}
.free-entry .art:disabled {
  cursor: default;
}
.free-message {
  grid-column: 1 / -1;
}
.free-picker {
  margin: 0 0 16px;
  min-width: 0;
}
.free-picker legend {
  color: var(--muted);
  font-size: .9375rem;
  padding-bottom: 6px;
}
.free-picker label {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 48px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--line);
  cursor: pointer;
}
.free-picker .chosen {
  color: var(--green);
  background: var(--soft);
  border-radius: 10px;
  font-weight: 700;
}
.free-picker input {
  width: 18px;
  height: 18px;
  flex: none;
  accent-color: var(--green);
}
.free-picker small {
  margin-left: auto;
  color: var(--muted);
}
.free-picker label:has(:disabled) {
  color: var(--muted);
  cursor: default;
}
:global(.club .shelf:has(> .free-entry)) {
  grid-template-columns: repeat(2, minmax(0, 1fr));
  max-width: 960px;
  margin-inline: auto;
}
@media (max-width: 620px) {
  /* 首发四款在手机上按两列成对排列。 */
  :global(.club .shelf:has(> .free-entry) article:first-child) {
    grid-column: auto;
  }
  :global(.club .shelf:has(> .free-entry) article:first-child .art) {
    aspect-ratio: 1.5;
  }
  :global(.club .shelf:has(> .free-entry) article:first-child .art span) {
    inset: auto auto 6px 6px;
    padding: 3px 6px;
    font-size: .75rem;
  }
  :global(.club .shelf:has(> .free-entry) article:first-child .caption) {
    flex-wrap: wrap;
    gap: 8px;
  }
  :global(.club .shelf:has(> .free-entry) article:first-child h2) {
    font-size: 1.125rem;
  }
  :global(.club .shelf:has(> .free-entry) .caption .game-button) {
    width: 100%;
    padding-inline: 4px;
  }
}
</style>

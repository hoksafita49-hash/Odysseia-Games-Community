<script setup lang="ts">
import type { LobbyClient } from "./club-lobby.js";
import Invitations, { type InvitationAction } from "./lobby/Invitations.vue";

const props = defineProps<{ client: LobbyClient; pending: boolean }>();
const { state, busy, uncertain, searching, now } = props.client;

function search(query: string) {
  if (props.pending || busy.value || uncertain.value || !state.value?.slots) return;
  void props.client.request({ type: "search", query });
}
function action(op: InvitationAction) {
  if (props.pending || busy.value || uncertain.value) return;
  if (op.type === "invite" || op.type === "cancel") {
    const seat = state.value?.seat;
    if (!seat?.host || seat.phase !== "waiting") return;
    void props.client.request({ ...op, roomId: seat.roomId });
  } else void props.client.request(op);
}
</script>

<template>
 <details v-if="state && (state.inbox.length || state.slots!==undefined)" :key="state.scope" class="club-invites">
  <summary>
   {{state.slots!==undefined ? '邀请好友' : '收到的邀请'}}
   <b v-if="state.inbox.length">{{state.inbox.length}} 条待处理</b>
  </summary>
  <Invitations v-bind="{scope:state.scope, now, inbox:state.inbox}"
    :slots="state.slots" :results="state.results" :outgoing="state.outgoing"
    :switch-from="state.switchFrom" :playing="state.playing" :via="state.via"
    :busy="pending || busy || uncertain" :searching="searching" @search="search" @action="action"/>
 </details>
</template>
<style scoped>
.club-invites {
  text-align:left;
  border-block:1px solid var(--line);
  padding-block:4px;
  margin-block:12px;
}
.club-invites summary {
  min-height:44px;
  padding:10px 8px;
  color:var(--green);
  font-weight:700;
  cursor:pointer;
}
.club-invites summary b {
  display:inline-block;
  margin-inline-start:8px;
  font-size:.875rem;
  color:#773a16;
}
</style>

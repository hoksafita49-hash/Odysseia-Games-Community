<script setup lang="ts">
import icon10 from "./icons/arrow-right.svg";
import icon4 from "./icons/arrow-up-right.svg";
import icon9 from "./icons/circle-help.svg";
import icon8 from "./icons/copy.svg";
import icon12 from "./icons/lock.svg";
import icon1 from "./icons/log-in.svg";
import icon2 from "./icons/log-out.svg";
import icon11 from "./icons/refresh-cw.svg";
import icon7 from "./icons/shield-check.svg";
import icon13 from "./icons/user.svg";
import icon5 from "./icons/volume-2.svg";
import icon6 from "./icons/volume-x.svg";
import icon3 from "./icons/x.svg";

const icons = {
  "log-in": icon1,
  "log-out": icon2,
  x: icon3,
  "arrow-up-right": icon4,
  "volume-2": icon5,
  "volume-x": icon6,
  "shield-check": icon7,
  copy: icon8,
  "circle-help": icon9,
  "arrow-right": icon10,
  "refresh-cw": icon11,
  lock: icon12,
  user: icon13,
};
defineProps<{ name: keyof typeof icons }>();
</script>

<template>
  <span class="game-icon" aria-hidden="true" :style="{ '--icon': 'url(' + JSON.stringify(icons[name]) + ')' }" />
</template>

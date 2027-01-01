import { createApp } from "vue";
import App from "./App.vue";
import { gateway } from "./gateway.js";
import "./entry.css";

createApp(App, { gateway }).mount("#app");

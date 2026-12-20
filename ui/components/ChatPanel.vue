<script setup lang="ts">
import { useOverlay } from '../useOverlay';
import ChatBox from './ChatBox.vue';

const { view } = useOverlay();
</script>

<template>
  <div class="chat-panel" aria-label="比赛聊天和直播间聊天">
    <ChatBox source="match" compact />
    <ChatBox v-if="view.showStreamChat" source="stream" compact />
  </div>
</template>

<script setup lang="ts">
defineProps<{ text: string }>();
</script>

<template>
  <span class="roster-player-name" :title="text">
    <span class="roster-player-name-text">{{ text }}</span>
  </span>
</template>
